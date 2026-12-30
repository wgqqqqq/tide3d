# 天穹突袭 · Skybreak

驾驶飞行服穿过悬空跑道，击落四架巡逻机，打破守门者 Archon 的护盾并进入传送门。一局十几秒。路线藏着三枚遗物，可以试试全收集或无伤通关。游戏只保存最佳用时。

从仓库根目录按[宿主准备说明](../../tools/three/native/README.md)配置环境，然后任选一端启动。

```sh
cargo tide play examples/skybreak/main.ts --platform web
cargo tide play examples/skybreak/main.ts --platform macos
```

| 操作 | 键鼠 | 触控 |
| --- | --- | --- |
| 移动 | WASD 或方向键 | 左半屏拖动 |
| 转向 | 鼠标拖动 | 右半屏空白区拖动 |
| 镜头回正 | E | CENTER |
| 跟随射程内最近目标 | 按住 L | 按住 LOCK |
| 连续射击 | 按住 F | 按住 FIRE |
| 闪避 | Q | DASH |
| 跳跃 | 空格 | JUMP |
| 重开 | R | RETRY 或结算按钮 |

1. 按住 F，向前跑上坡桥。射击会自动选敌，按住 L 可以让镜头也朝向目标。松开 L 后按 E 回正。红圈收紧时留意 `DODGE NOW`，按 Q 可以免伤，移动中闪避还会加速。
2. 击落前三架无人机后，站到渡台中央。到岸后继续向前，在红白路障前起跳，拿到第二枚遗物。第三枚在竞技场右侧。
3. 最后的巡逻机和首领都要击倒。首领的四格金色护盾耗尽后才能削减生命，单次命中会造成两点伤害。能量墙消失后走进门。跌落、被击倒或通关都能重开。

## 用四个接口搭出关卡

[main.ts](main.ts) 组织关卡和输入。[world.ts](world.ts) 负责布景与照明，[effects.ts](effects.ts) 负责命中、闪避和推进器，[hud.ts](hud.ts) 负责界面和触控。下面是最小的装配示例，假设已导入资源并创建 `game`。在这个片段里，平台只有碰撞体，完整的可见跑道由 `course()` 添加。

```ts
import { addThirdPerson, addCombat } from '@tide3d/engine/kits';

const [stage, pilot] = await Promise.all([
  game.loadScene(layout, { kit }),
  game.models.load(suit),
]);
game.levels.add('ridge', (level) => {
  const world = stage.spawn(level);
  const hero = world.get('pilot');
  pilot.scene.position.y = -0.9;
  hero.add(pilot.scene);
  level.onLeave(() => hero.remove(pilot.scene));
  const rig = addThirdPerson(level, level.character(hero));
  const anim = level.own(pilot.animator({
    idle: 'Idle', run: 'Run', hurt: { clip: 'Hurt', once: true }
  }));
  const enemy = world.get('scout');
  const combat = addCombat(level, {
    hp: 5, damage: 1, cooldownTicks: 13, range: 9,
    enemies: [{ hp: 3, damage: 1, range: 4, cooldownTicks: 58, windupTicks: 68 }],
  });
  level.onTick(() => {
    rig.update();
    anim.set(rig.moving ? 'run' : 'idle');
    const hit = combat.step([enemy.position.distanceTo(hero.position)], {
      attack: game.input.held('attack'),
    });
    if (hit.hurt) anim.trigger('hurt');
    if (hit.killed === 0) enemy.visible = false;
  });
});
game.levels.go('ridge');
```

- [场景资产](../../packages/engine/SCENES.md)将 [ridge.json](ridge.json) 的 27 个摆放点与 [kit.glb](kit.glb) 中的五类静态部件组合。清单控制碰撞体尺寸、出生点、敌人和遗物位置。
- [第三人称控制器](../../packages/engine/THIRD-PERSON.md)负责相机相对移动、转向、锁定与避障。地面、跳跃、斜坡和平台由 [Rust 角色物理](../../packages/engine/PHYSICS.md)处理。
- [角色动画](../../packages/engine/ANIMATION.md)在待机、奔跑和跳跃之间切换。站立开火、受击和闪避按优先级打断。移动射击保留跑跳姿态，枪口和命中特效独立播放。
- [战斗组件](../../packages/engine/COMBAT.md)在 Rust 中结算冷却、蓄力、伤害和闪避。关卡传入敌人距离，使用 `Infinity` 暂时隔离首领。

## 素材与复跑

角色基础网格、骨骼和步行动画来自 [Cesium Man](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CesiumMan)。Tide3D 制作了飞行服、贴图、五个额外动作和场景零件。素材已随仓库提供，详情见 [CREDITS.md](CREDITS.md)。只有重新制作资产时才需要原始 GLB。

```sh
node tools/three/build.mjs
node tools/skybreak-suit.mjs /path/to/CesiumMan.glb
node tools/skybreak-kit.mjs
```

[双端验收记录和复跑命令](../../docs/alpha-2-skybreak-2.zh-CN.md)区分了普通试玩包、带输入脚本的窗口测试和材质对照。
