# 玩家战斗、蓄力预警和闪避

Alpha-2 第八轮。用 `addCombat(level, options)` 配置一名玩家和 1 至 32 个敌人。在每个活动的固定步调用一次 `step()`，传入双方距离和本步输入。Rust 判定射程、攻击时机、护盾、伤害和死亡。TS 负责选敌、移动和反馈。退出关卡、同名重开或关卡构建失败时，关卡负责释放对应的战斗实例。

## 给角色加上攻击和闪避

把下面的代码放进关卡构建函数。假设角色 `hero`、普通敌人 `drone`、首领 `boss` 已在同一父节点下，并且父节点没有缩放。将 `attack` 和 `dodge` 绑定到键盘或[触屏按钮](CONTROLS.md)。如果已经有角色控制器，复用原来的 `rig`，每步只更新一次。

```ts
import { addThirdPerson, addCombat } from '@tide3d/engine/kits';

const rig = addThirdPerson(level, level.character(hero));
const targets = [drone, boss];
const fight = addCombat(level, {
  hp: 5, shield: 2, range: 8, damage: 2, cooldownTicks: 15,
  invulnerabilityTicks: 30, dodgeTicks: 12, dodgeCooldownTicks: 45,
  enemies: [
    { hp: 4, range: 4, damage: 1, windupTicks: 45, cooldownTicks: 30 },
    { hp: 8, shield: 4, range: 6, damage: 2, windupTicks: 60, cooldownTicks: 45 },
  ],
});

let fire = false, dodge = false;
level.onInput('attack', () => { fire = true; });
level.onInput('dodge', () => { dodge = true; });
level.onTick(() => {
  if (fight.hp === 0) return;
  const distances = targets.map((t) => hero.position.distanceTo(t.position));
  const event = fight.step(distances, { attack: fire || game.input.held('attack'), dodge });
  fire = dodge = false;
  if (event.killed >= 0) targets[event.killed].visible = false;
  if (event.hurt) game.audio.play('hit');
  if (event.died) {
    rig.enabled = false;
    return;
  }
  rig.update({ sprint: fight.dodgeTicks > 0, face: targets[event.hit] });
});

level.inspect('combat', () => ({
  tick: fight.tick, hp: fight.hp, shield: fight.shield, kills: fight.kills,
  target: fight.target, warnings: fight.enemies.map((e) => e.charge),
}));
```

示例保留短按边沿，按住攻击时按冷却连发。闪避从按下的那一步生效，玩家移动时由[第三人称控制器](THIRD-PERSON.md)加速。静止时也能闪避。首领使用更厚的护盾和更长的蓄力，攻击模式和转阶段由游戏设计。

## 一步中发生什么

1. 按 `enemies` 的顺序提供非负距离。敌人倒下后保留原槽位。若物体父节点不同，可用 `game.worldPositions()` 计算世界距离。需要墙壁遮挡时，由游戏做[射线检测](PHYSICS.md)，给该槽传 `Infinity` 阻断双向攻击，并取消蓄力。
2. 未传 `target` 时自动锁定射程内最近的存活敌人，等距时排在前面的优先。传入从 0 开始的敌人编号可指定目标，目标死亡或超出射程时不会改选。传 `-1` 可向空处攻击。守塔游戏也可以按离终点的距离选敌，将选中的编号交给同一个接口。
3. Rust 先递减冷却和剩余免伤时间，再处理闪避和玩家攻击。二者可在同一步发生。击杀会打断该敌人的攻击。武器冷却 15 步时，第 1 步射击后最早第 16 步再次射击。打空同样消耗冷却。
4. 各敌人按配置顺序行动。预警 2 步时，第 1 步进入射程，第 2 步充满，第 3 步仍在射程内才攻击。随后冷却完毕才能重新蓄力。离开射程会取消预警，冷却继续。伤害先扣护盾，余量再扣生命。受击后默认 30 步内免疫后续攻击，设为 0 允许同一步多次受伤。
5. 玩家死亡后停止计时，再次调用不会重复发出死亡事件。敌人全部倒下后仍可射击、闪避和前往终点。关卡自行决定何时结算。暂停时跳过 `step()`。重开从初始配置开始，当前没有战斗中途读档。

## 读状态和触发反馈

| 读取位置 | 含义 |
| --- | --- |
| `fight.hp / shield / kills / tick` | 剩余生命、护盾、累计击杀和该实例已完成的步数，初始为第 0 步 |
| `fight.target` | 本步结束时仍存活的锁定目标，未锁定或刚击杀为 −1。射线终点可用 `event.hit` |
| `fight.enemies[i]` | 稳定的只读视图。含 `hp`、`shield`、剩余 `cooldownTicks` 和 `windupTicks`。`charge` 空闲时为 0，最后一个预警步为 1。`attacked` 表示本步出手，遇到免伤也为真 |
| `event.fired / hit / killed` | 是否开火、命中的敌人编号、击杀的敌人编号。编号为 −1 表示没有对应事件。命中护盾也算命中 |
| `event.dodged / evaded` | 本步启动闪避、本步因闪避躲过至少一次攻击 |
| `event.hurt / died` | 本步损失的护盾和生命总量、玩家本步是否死亡 |

所有 `Ticks` 参数使用整数模拟步。生命、伤害和攻击冷却为正整数，射程为有限正数。护盾默认为 0。生命与护盾之和、所有计时参数和伤害均不得超过 4,294,967,295。敌人 `windupTicks` 为 0 时无预警。默认闪避持续 12 步，两次启动相隔至少 45 步。持续时间为 0 时禁用闪避，冷却不得短于持续时间。`fight.dodgeTicks`、`fight.dodgeCooldownTicks`、`fight.invulnerabilityTicks` 和 `fight.cooldownTicks` 都是当前剩余步数。

## 逻辑回归

原生 Rust 可直接使用 `tide3d::combat::Combat`，无须 JS、GPU 或 DOM。QuickJS 和 Web/Wasm 共用同一份 Rust 结算和版本化数组协议。按[宿主说明](../../docs/gameplay-foundations.zh-CN.md)更新 Web 后端后，在仓库根目录运行下列测试。JS 测试还用 30 Hz 和 120 Hz 的帧间隔推进同一段连发和短按闪避，逐步比较 6 个固定步的事件。窗口呈现和触控验证单独记录。

```sh
cargo test --locked -p tide3d-combat
cargo test --locked -p tide3d-js --lib simulation::combat_in_quickjs
node --test packages/engine/combat.test.mjs
```
