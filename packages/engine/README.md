# @tide3d/engine

用 `@tide3d/three` 创建场景、相机和物体，交给 `Game` 驱动。Web 和原生 QuickJS 宿主运行同一个 `main.ts`。采用 `Game` 后只启动一个循环。

## 最小入口

把下面的代码放进 [TS 或 JS 模板](../../tools/three/native/README.md)即可看到旋转的方块。按住右方向键加速。

```ts
import * as THREE from '@tide3d/three';
import { Game } from '@tide3d/engine';

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
camera.position.z = 4;
const cube = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial({ color: 0x36ad89 }));
const light = new THREE.DirectionalLight(0xffffff, 2);
light.position.set(3, 4, 5);
scene.add(cube, light, new THREE.AmbientLight(0xffffff, 0.5));

const game = new Game({ scene, camera });
game.onTick(({ delta }) => {
  cube.rotation.y += delta * (game.input.held('right') ? 4 : 1);
});
game.start();
```

## 选择入口与迁移

| 需要 | 从哪里导入 |
| --- | --- |
| 时钟、输入、场景访问、存档和六个按需系统 | `@tide3d/engine`，从 `Game` 开始 |
| 通用工具，如 `Inventory`、`Goals`、`addPickup`、`addNPC`、`NavGrid`、`GpuKernel` | `@tide3d/engine`，按名字导入 |
| [建造](BUILDING.md)、[生产](SETTLEMENT.md)、[物流](LOGISTICS.md)、[商贸](TRADE.md)、[按位置交付](DELIVERY.md) | `@tide3d/engine/kits`，如 `addBuildSite`、`addSettlement`、`addLogistics`、`addTrade`、`Delivery` |
| 角色和世界预设 | `@tide3d/engine/kits`，包括 `addRPG`、`addParty`、`Squad`、`huntQuest`、`addClock`、`addEscort`、[战斗](COMBAT.md)和[第三人称镜头](THIRD-PERSON.md) |
| [路线](ROUTE.md)、[跟车和追拍](FLOW.md)、[路网](NETWORK.md)、[GPU 车道](GPU-NETWORK.md)与街区 | `@tide3d/engine/kits`，如 `Route`、`Flow`、`followRoute`、`RoadNetwork`、`NetworkFlow`、`GpuNetworkFlow`、`MirroredCircuit`、`District` |
| [单独使用 GPU 计算](GPU-KERNEL.md)或[后处理管线](RENDERING.md) | `@tide3d/engine/compute` 或 `@tide3d/engine/composer` |

这些子路径随同一个包发布。升级时，把预设函数、独立模型和配套类型一起移到 `@tide3d/engine/kits` 导入，根入口已移除这些导出。调用参数、组件 ID 和存档格式保持不变。自定义行为直接用核心的 [`level.use(id, setup)`](COMPONENTS.md)。

例如，在上面的场景里加一条生产线，保留场景、相机和方块，用下面的代码替换原来的引擎导入和游戏循环。预设不会自动安装系统，关卡托管的生产线只需要 `levels`。

```ts
import { Game, levels } from '@tide3d/engine';
import { addSettlement, type SettlementOptions } from '@tide3d/engine/kits';

const game = new Game({ scene, camera, systems: [levels] });
const recipe: SettlementOptions = { population: 12 };
game.levels.add('port', level => {
  const yard = addSettlement(level, 'yard', recipe);
  level.onTick(({ delta }) => {
    if (!yard.stats.stalled) cube.rotation.y += delta;
  });
});
game.levels.go('port');
game.start();
```

宿主按具名导入打包，未使用的预设会被剔除。直接运行未打包的 ES 模块时，导入 `/kits` 会加载该入口引用的所有预设。只导入根入口不会加载它们。

## 按需安装系统

从根入口导入需要的系统并传给 `systems`。TypeScript 会推断可用方法。下面是一份独立的拾取示例，只加载物理和计数器。

```ts
import * as THREE from '@tide3d/three';
import { Game, physics, hud, addPickup } from '@tide3d/engine';

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
camera.position.z = 5;

const player = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ color: 0x36ad89 }));
const floor = new THREE.Mesh(new THREE.BoxGeometry(8, 0.2, 6), new THREE.MeshBasicMaterial({ color: 0x6a7780 }));
floor.position.y = -0.6;
const gem = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), new THREE.MeshBasicMaterial({ color: 0xffce44 }));
gem.position.x = 2;
scene.add(player, floor, gem);

const game = new Game({ scene, camera, systems: [physics, hud] });
game.physics.attach(floor, { type: 'static' });
const body = game.physics.attach(player, { type: 'dynamic' });

game.input.on('jump', () => body.applyImpulse(0, 6, 0));
game.onTick(() => {
  const direction = Number(game.input.held('right')) - Number(game.input.held('left'));
  body.move(direction * 3, 0);
});

let score = 0;
game.hud.set('score', score);
addPickup(game, gem, { onCollect: () => game.hud.set('score', ++score) });
game.start();
```

| 需要 | 加入 `systems` 的导出 | 用法 |
| --- | --- | --- |
| 关卡、角色与模板 | `levels` | `game.levels.add`、`game.actors`、`game.assets` |
| 物理 | `physics` | `game.physics.attach`、`level.body` |
| 模型与动画 | `models` | `game.models.load`、`game.loadScene` |
| 面板、按钮 | `ui` | `game.ui.mount`。`panelInput: true` 也需要它 |
| 数字计数器 | `hud` | `game.hud.set` |
| 声音 | `audio` | `game.audio.play` |

`level` 方法同时需要 `levels`。辅助函数可声明 `game: Game<'ui'>` 或 `level: Level<'physics'>`，只列出自己要用的能力。省略系统的 JS 调用会收到 `TIDE_MISSING_SYSTEM`。运行期载入的场景含碰撞体时还需要 `physics`。

`game.stop()` 解除窗口输入和渲染循环，可再启动。退出时调用 `game.dispose()`，它会取消订阅，卸载当前关卡，释放模型和自建渲染器。先按需要调用 `save()`。传入的场景、相机、渲染器及应用自行创建的资源归调用方所有。

[固定步与镜头顺序](SCHEDULER.md) · [物理与查询](PHYSICS.md) · [输入](CONTROLS.md) · [动画](ANIMATION.md) · [灯光与特效](RENDERING.md) · [资源与场景切换](STREAMING.md) · [动态障碍和导航](NAVIGATION.md) · [程序化世界](PROCEDURAL.md) · [系统迁移](../../docs/alpha-2-runtime.zh-CN.md)

## 同一份 TS 在四个宿主上玩

[珊瑚中继站](../../examples/reef-relay/README.md)展示如何把中文按钮、带贴图的骨骼模型、盒碰撞和进度存档接到同一关卡。面板使用独立的 `renderer.overlayRoot`，不会改变 `scene.children`。`renderer.info.tide.overlayMeshes` 只统计本次提取的屏幕网格。普通 three.js 渲染器沿用兼容路径。

把可独立卸载的行为放进 [`level.use(id, setup)`](COMPONENTS.md)。回调返回自己的对象，订阅、物理体、资源和存档随组件一起退出。

```ts
const panel = level.use('panel', scope => {
  const node = new THREE.Group();
  scope.add(node);
  scope.onTick(({ delta }) => { node.rotation.y += delta; });
  return node;
});
panel.position.y = 2;
level.remove('panel');
```

给关卡提供观察数据时调用 `level.inspect('sonar', () => ({ stage }))`。回调须同步返回 JSON 值，按需采集，结果可从 `game.snapshot().components?.sonar` 和 `cargo tide inspect scene` 读取。返回值是取消函数。离开关卡自动清理。持久化仍用 `level.persist` 或 `game.save`。

## 固定步交通

[夜港](../../examples/nightport/README.md)里，`MirroredCircuit` 明确选用固定双环预设，包含镜像路径、分流和过线计数。自定义节点、边和目标请用 `RoadNetwork` 与 `NetworkFlow`。把它交给关卡管理，每个模拟步调用一次。图形和经营规则保持独立。

```ts
import { MirroredCircuit } from '@tide3d/engine/kits';

const fleet = level.own(new MirroredCircuit({ count: 48 }));
level.onTick(() => {
  const result = fleet.step(channelClosed);
  receipts += result.delivered * rate;
  mesh.instanceMatrix.array.set(fleet.matrices);
  mesh.instanceMatrix.needsUpdate = true;
});
```

`mesh` 是同容量的 `THREE.InstancedMesh`。船头沿局部 −Z，矩阵按列主序排列。动态批次需维护包围体或关闭整批视锥裁剪。`step(true)` 让新到岔口的对象走较慢的支线，已经进入的对象按原路线航行。每条环线最多容纳 24 个对象，`origin`、`scale` 和 `pairsPerRow` 决定布局。当前只支持固定环线、跟车和分流，未覆盖任意航路网、船体刚体和自由转向。

`snapshot()` 按需生成存档，用 `new MirroredCircuit(options, saved)` 恢复。业务账本应与船队一起保存。`deliveries` 是累计交付游标，`delivered` 是单步新增数。使用快照恢复后的第一次 `step` 返回值结算，避免重复计入存档步。若要跨场景持续航行，用游戏级固定步持有单一实例，在整个游戏结束时 `dispose()`，不要让离开的关卡释放它。

## 关卡对象与动态通道

在拾取示例的 `systems` 加入导入的 `levels`，在 `game.start()` 前给北桥放置信使，按 E 让它通行。下面单独演示导航，带碰撞、存档和开门动画的版本见[风灯群岛](../../examples/beacon-isles/README.md)。

```ts
import { NavGrid, GridNavigator } from '@tide3d/engine';

const sign = game.assets.prefab('sign', () => new THREE.Mesh(new THREE.BoxGeometry()));
game.levels.add('port', level => {
  sign.spawn(level).position.set(-1, 0, 0);
  const grid = level.own(new NavGrid(4, 1));
  grid.setBlocked(1, 0);
  const npc = level.register('courier', new THREE.Mesh(new THREE.SphereGeometry(0.25)), ['friend']);
  level.actor(npc);
  const route = new GridNavigator(npc, grid, { speed: 2 }).moveTo(3, 0);
  level.onInput('interact', () => grid.setBlocked(1, 0, false));
  level.onTick(({ delta }) => route.update(delta));
});
game.levels.go('port');
```

- 构建时用 `level.find('courier')`，切换成功后用 `game.find('courier')` 和 `game.query('friend')`。`register` 不改变父子关系。关卡字符串别名独立于 `name`，在同一关卡内唯一。`game.id(node)` 得到当前游戏内稳定的数字 ID，可传给 `game.find(id)` 查找当前关卡已注册的对象，或用 `game.physics.get(id)` 查物理体。存档请保存业务键。标签查询返回数组副本。`game.snapshot().scene` 和 `cargo tide inspect scene` 为登记过的节点提供 `gameIds`、`tags`。
- `level.actor` 托管行为，无父节点的角色自动加入关卡。`level.onTick`、`level.afterPhysics`、`level.onInput`、`level.body` 和 `level.own` 随退出或构建失败清理。跨关卡角色可继续用 `game.actors.add`。
- `NavGrid` 的四方向等权网格由 Rust 持有，最多 1,048,576 格。`path([x,z], [x,z])` 返回包含两端的最短路径，不可达返回 `null`。`setBlockedCells(cells, blocked)` 批量修改。`GridNavigator` 按父节点局部 XZ 行走，通过 `origin` 与 `cellSize` 映射网格，目标取最近格心。阻塞时为 `blocked`，网格变化会重规划。不要让动态物理或第二条巡逻路径同时控制该物体。
- `prefab` 只支持静态模板。`spawn(level)` 克隆节点并共享几何、材质，独立改色要先克隆材质。`game.assets.release('sign')` 让模板退出缓存，禁止继续生成。最后一个所属关卡退出后调用可选的 `dispose(template)`。仅清理模板独占资源。`active`、`retired` 和 `released` 描述 JS 生命周期，GPU 的实际回收由后端决定。

## 一个可交互的 NPC

由关卡托管模型和控制器。把玩家放在 `level.root` 下，用模型的局部 XZ 坐标定义路径。

```ts
import { addNPC, getNPC } from '@tide3d/engine';

const guide = addNPC(level, 'guide', model, {
  grid,
  patrol: [[1, 1], [1, 3]],
  dialogue: ['早上好。'],
});
level.onInput('interact', () => guide.talk(player));
```

- `getNPC(game.find('guide'))` 读取活动控制器。`guide.canTalk(player)` 检查距离与通路。`talk` 逐条显示 `guide.line`，`cancel()` 取消交谈。`enabled: () => session.playing` 可随游戏暂停。
- `behavior` 是可选的行为工厂。`actor.move([x,z], delta)` 复用角色导航器。`step(delta)` 返回 `true` 时占用本步，返回 `false` 时继续巡逻。`interact(player)` 在最后一次确认时运行。`interaction` 也可以设为 `'immediate'` 跳过对话，或 `'disabled'` 暂停交谈。`kind` 标识行为。自定义持久化必须成对提供 `save` 与 `restore`。`inspect` 提供独立的调试数据，退出时执行 `dispose`。
- `game.save(data)` 记录位置、巡逻目标、对话行与行为数据，`persist: false` 关闭持久化。`game.load()` 后再 `game.levels.go(name)` 会恢复并重新规划路线。NPC 存档为 v2，旧格式、行为种类不符或损坏的数据会报 `TIDE_NPC_SAVE`，并附带 `entityId`。可用 `guide.snapshot()` 或 `game.snapshot().components['npc:guide']` 观测状态。

[风灯群岛](../../examples/beacon-isles/guard.ts)显式选择狩猎任务。只有用到它时才导入决斗组件。是否隐藏敌人、如何发奖和何时存档由应用决定。

```ts
import { addNPC } from '@tide3d/engine';
import { huntQuest } from '@tide3d/engine/kits';

const guard = addNPC(level, 'watch', ranger, {
  grid,
  dialogue: ['请帮我赶走寄居蟹！'],
  behavior: huntQuest({
    title: '守护港口', enemy: crab, reward: '星章',
    combat: { hp: 8, damage: 2, enemyHp: 12, assistDamage: 3 },
    onDefeated: defeated => { crab.visible = !defeated; },
    onEvent: () => game.save(),
  }),
});
level.onInput('interact', () => guard.talk(player));
level.onInput('assist', () => guard.behavior.assist(player));
```

角色在最后一句确认后接任务。近战接触、协助距离、网格通路和独立冷却决定命中，冷却单位为秒。失败可重试。获胜后 `guard.behavior.quest` 变为 `'ready'`，返程后再对话触发一次 `'reward'`。`guard.behavior.reward` 持有标识。敌人和玩家应与守卫处于同一关卡根节点下。

### 其他关卡组件

保存多个相互依赖的模拟器时，用 [`level.world`](WORLD-SAVE.md) 将具名系统和业务字段挂在同一个关卡组件上。构建和存档前可检查它们是否处于同一逻辑步。

`level.persist('lever', { save: () => open, restore: value => { open = value } })` 可托管其他显式 JSON 状态。每个关卡内键唯一，保留 `npc:角色ID` 给 NPC。注册时同步恢复，切换时先暂存活动状态，目标构建成功后再提交。关卡就绪后只保存本轮已注册的键，未激活关卡保持原档。请在构造时声明 `whenReady`、`onReady` 等延迟挂载，挂载完成前或挂载失败时未注册的键仍然保留。`game.load` 选择下次构建使用的状态，当前关卡继续运行至切换。`level.whenReady(promise, mount)` 让晚到的可选资源仅挂到仍然有效的关卡，退出后返回 false，原共享下载仍可完成。

`level.detail.add(mesh, coarseGeometry, { size: 2, below: 0.1 })` 让 `Game.render` 在物体的投影直径低于视口高度约 10% 时自动使用指定低模。`size` 是局部直径。成组预制体可以传入 `Map<原几何, 低模几何>`。默认阈值两侧有 8% 迟滞。`game.levels.detail?.snapshot()` 统计最近一次选档，包含屏幕外登记物体。只支持静态网格，几何由调用方持有，离开关卡恢复原几何。切档可触发上传。

## 组队、区域与任务奖励

在关卡构建器里声明一次规则。下面的 `hero`、`guard`、`scout` 和 `wisp` 是已放到可走格子的 three.js 对象，后三者交给小队控制位置。`grid` 的原点为 `[0, 0]`。示例沿用默认的互动和跳跃按键，实际游戏使用 F、H 和独立背包面板。

```ts
import { addRPG, addParty } from '@tide3d/engine/kits';

const heroRPG = addRPG(level, 'hero', {
  coins: 8,
  items: { staff: { slot: 'hand', price: 8, power: 3 } },
  skills: { wave: { power: 6, cooldown: 1.6, requires: 'staff' } },
  quests: [{ id: 'arm' }, { id: 'clear', reward: { coins: 6 } }],
});
const grove = level.zone('grove', hero, { center: [8, 4], radius: 3, exitRadius: 4 });
const stats = { hp: 14, damage: 2, range: 1.5, cooldown: 0.7 };
const team = addParty(level, 'north', {
  grid,
  deploy: () => heroRPG.complete('arm'),
  engage: () => grove.inside,
  allies: [
    { ...stats, id: 'guard', object: guard, rally: [5, 3] },
    { ...stats, id: 'scout', object: scout, range: 3, rally: [5, 5] },
  ],
  enemies: [{ ...stats, id: 'mist', object: wisp }],
  onHits(_hits, state) {
    if (state.status === 'won') heroRPG.advance('clear');
    game.save();
  },
});
level.onInput('interact', () => {
  if (heroRPG.buy('staff') && heroRPG.equip('staff')) {
    heroRPG.advance('arm');
    game.save();
  }
});
level.onInput('jump', () => {
  if (team.canAssist) team.assist(heroRPG.cast('wave'));
});
```

- `addRPG` 在固定步推进技能冷却。`addParty` 将模型注册到关卡，可调用 `game.query('ally')`、`game.find('mist')`。两者在 `game.save()` 时自动写入 `rpg:hero` 和 `party:north`。`game.load()` 后进入关卡恢复。将游戏的暂停判定传给 `enabled`，见 [实际装配](../../examples/beacon-isles/adventure.ts)。
- `buy`、`sell`、`give`、`use` 支持数量。装备唯一，占用槽位时需要先 `unequip(slot)` 才能卖出。价格未定义的物品只能通过奖励等途径获得。`advance` 只推进当前任务，奖励发放一次。`cast` 在未解锁或冷却中返回 0。`cooldown` 的查询值为剩余模拟步数，配置值为秒。`new RPG(options)` 可独立使用，此时自行调用 `step` 和存档。
- `level.zone` 使用角色父节点局部 XZ，首次有效固定步可触发 `onEnter`，走出外圈触发 `onExit`。`deploy` 控制显示与集结，`engage` 控制战斗。友军追击，敌人驻防，双方依据网格遮挡决定是否可命中。`team.retry()` 仅在败退时重置。已有移动系统可独立用 `new Squad({ allies, enemies })`，每个固定步按友军行、敌人列提交距离表。上限每方 32 个，见 [底层接口](squad.d.ts)。
- 坦克可设 `threatMultiplier`，默认 4。物品可设 `sellPrice`，默认买价的一半向下取整，0 禁止出售，也可给只有掉落来源的物品定回收价。
- `game.snapshot()` 与 `cargo tide inspect scene` 在有相关组件时返回 `campaigns`、`parties` 和 `zones`。存档和关卡索引使用稳定 ID，运行时观察不推进游戏。

### 静态装饰

```ts
import { StaticScatter } from '@tide3d/engine';

const rocks = level.own(new StaticScatter(level.root, { cellSize: 15 }));
rocks.add(...unattachedRockMeshes).build();
const counts = rocks.snapshot();
```

只交给它不再需要单独控制的、尚未挂载的静态网格。默认只合并几何与材质引用相同且绘制状态兼容的物体。有子节点、名字、变形、透明度或自定义绘制等情况时保留原物体。构建一次，退出时清理生成的实例缓冲，原几何和材质仍由调用者持有。角色、碰撞、交互点和需要独立切换 LOD 的树留在原场景层。`drawables` 统计生成的场景节点。

很多装饰只差一个颜色时，可以用 `new StaticScatter(level.root, { bakeColors: true })`。在 Tide3D 宿主上，Rust 一次性编译静态变换和实例颜色。[StaticCluster](HLOD.md) 的近景也接受这个选项。合批后的颜色固定，后续改源材质不会影响该批次。动态实例通过 [NetworkFlow.bind](NETWORK.md) 直接借用模拟输出。流送纹理见 [loadTexture](STREAMING.md)。

## 职业、升级和分支选择

给前面的 `addParty` 队员加上角色即可启用职业规则。`role: 'tank'` 的伤害产生四倍仇恨，`role: 'damage'` 的伤害按原值累计。`role: 'healer', heal: 3` 优先回复射程内生命比例最低的存活队友，也能治疗自己。无伤员时参与输出。治疗与攻击共用冷却，只有实际恢复量产生仇恨。`onHits` 中治疗事件附有 `heal` 字段，`damage` 为零。快照里的 `target` 始终指向进攻目标。没有指定职业的旧队伍保留旧的集火规则。

下面的片段是独立的任务示例。选中一个分支后，游戏在对应目标完成时调用 `advance`。默认技能可直接用，升级技能才消费技能点。

```ts
import { addRPG } from '@tide3d/engine/kits';

const rpg = addRPG(level, 'keeper', {
  levels: [100, 200],
  items: { ring: { slot: 'ring', power: 2 } },
  drops: { grove: { xp: 100, items: { ring: 1 } } },
  skills: {
    wave: { power: 6 },
    surge: { power: 10, prerequisite: 'wave', cooldown: 1.4 },
  },
  quests: [{ id: 'east', choices: {
    hunt: { reward: { coins: 8 } },
    rescue: { reward: { coins: 5 } },
  } }],
});
if (rpg.loot('grove')) rpg.equip('ring');
rpg.learn('surge');
rpg.choose('east', 'rescue');
```

`levels` 使用累计经验阈值。每升一级给 1 点，可用 `rpg.level`、`rpg.xp`、`rpg.points` 查询。技能声明 `prerequisite` 后默认消耗 1 点，`cost` 可显式指定。装备条件 `requires` 在施法时检查。`loot` 按稳定来源去重，`choose` 仅接受当前任务的首个合法选择。RPG 读取 v3 快照。普通堆叠物品用 `rpg.inventory.count(id)` 查询，装备由 RPG 独立追踪。传入共享的 `Inventory` 时，由库的持有者存一次余额，详见[库存与建造](BUILDING.md)。

### 世界时钟、天气与护送

```ts
import { Atmosphere } from '@tide3d/engine';
import { addClock, addEscort } from '@tide3d/engine/kits';

const clock = addClock(level, 'isles', { hour: 11, daySeconds: 240 });
const sky = level.own(new Atmosphere(level.root, { rain: 480 }));
level.onTick(({ tick }) => {
  const weather = clock.weather === 'storm' ? 'storm' : 'clear';
  sky.update(tick / 60, clock.hour, weather);
});
const escort = addEscort(level, 'chick', chick, {
  grid, leader: hero, destination: [1, 1], radius: 5,
  onArrive() {
    if (rpg.choice('east') === 'rescue') rpg.advance('east');
    game.save();
  },
});
level.onInput('interact', () => {
  if (escort.start()) {
    clock.advanceTo(17.5);
    clock.setWeather('storm', 30);
    game.save();
  }
});
```

`clock.advanceTo` 只向前跳时，`setWeather` 省略时长时持续到下次改动。`addClock` 与 `addEscort` 均可传入 `enabled` 统一暂停。护送的终点是关卡局部 XZ，跟随者和主角位于同一层级。开始时主角需要在半径内，离开后跟随者停下等候。`status` 可为 `idle`、`moving`、`waiting`、`blocked` 或 `arrived`。`game.save()` 时按组件 ID 保存，`game.snapshot()` 和 `inspect scene` 可查 `clocks`、`escorts`。

`Atmosphere` 提供一对灯光与可选实例雨丝。传入 `{ shadows: true, center, size }` 开启单平行光投影，设置网格 `castShadow` 和接收面 `receiveShadow`。自行传入渲染器时需启用 `renderer.shadowMap.enabled`。接入时替换原来的通用照明，避免叠加。由场景传入动画秒、世界小时和 `clear` 或 `storm`。见[完整示例](../../examples/beacon-isles/art.ts)。

## 验证

在仓库根目录中使用 Node.js 22.15+。按 [Three SDK 构建说明](../three/README.md) 准备 r188 与 Wasm 工具链。测试直接加载构建出的 Three 核心与 Rust/Wasm 模拟模块。

```sh
node tools/three/build.mjs
npm test --prefix packages/engine
```

测试覆盖 tick 0、零步帧与补步、输入边沿、跳跃落地、碰撞拾取、30 Hz 与 120 Hz 回放一致、父节点变换、越权写、代际复用、显式诊断预览、键盘及停止循环。Node 测试验证 HUD 的网格、贴图及投影位置。GPU 像素与真实设备输入另行验收。用 [Agent 命令](../../docs/runner.md) 回放示例。

```sh
cargo tide simulate --entry examples/alpha-1/main.ts --input examples/alpha-1/replay.json --seed 42 --ticks 180 --headless --json
node tools/agent/play.mjs examples/alpha-1/main.ts
```

## 时间、输入和场景

- 在关卡构造期间注册 `level.onReady(() => { ... })`，在该关下一次固定步提交后查询地形、附近物品或建造区。回调只执行一次，初始场景可在 tick 0 读取。提前退出会自动注销。它不会等待后续异步加载。
- `game.start()` 提交 tick 0，无积分、无输入。普通宿主绑定方向键、空格、E 和 R，对应 `left/right/up/down/jump/interact/restart`。触摸按钮或自定义控制器用 `game.input.set(action, pressed)` 将按下或释放排到下一步。定义自有画布时传入 `renderer`，自行管理尺寸。默认画布保持相机纵横比。用 `game.stop()` 停止监听和呈现，再次启动保留模拟状态。
- `new Game({scene, camera, touch: true})` 开启触控。左半屏按住后从落点拖动，偏移超过该轴长度的 4% 时触发方向键，可斜向移动。右半屏按下触发 `interact`，两指可以同时操作。松手、取消或失焦会释放相应控制。Web 只在显式启用时接管画布指针。原生窗口按实际屏幕比例扩展视野，保留原有取景。
- 固定步长 1/60 秒，`game.onTick(({tick,delta}) => …)` 在 Rust 积分前执行。按键边沿先到达 `input.on`。用 `input.pressed(action)` 查询这一步是否刚按下，同一步松开仍为真，在 `onTick` 和 `afterPhysics` 多次读取都有效。按住时从下一步起只剩 `input.held(action)` 为真。订阅返回取消函数。每帧运行 0 到 6 步，零步帧保留输入，失焦释放按键。
- 移动用 `onTick`。需要按本步碰撞后的位置交互、更新姿态或存档，用 `game.afterPhysics(({ tick, delta }) => …)` 或 `level.afterPhysics`。此时网格已同步，传感器回调和模型动画采样已完成。需要读取控制器的最终镜头时用 `game.afterStep`。补步时每步各执行一次，tick 0 和零步帧不执行。见[在移动平台上记录落点](PHYSICS.md#在移动平台上记录落点)。
- `body.move(x,z)` 设置持续水平速度，`applyImpulse(x,y,z)` 叠加速度，`teleport(x,y,z)` 以世界坐标瞬移并清零速度。默认竖直重力为 -18，平面玩法可传 `gravity: 0`。地板需显式挂接。
- Rust 在首次提交时接管挂接物体的世界位置。SDK 把已完成步的结果换算回父节点下的局部位置。之后直接修改 `object.position` 会产生 `PHYSICS_OWNERSHIP`，同步时恢复。视觉旋转与缩放仍可修改。支持以物体原点为中心的轴对齐箱体。居中的 `BoxGeometry` 可自动取初始世界包围盒尺寸，其余对象传 `size: [宽,高,深]` 世界全长。改变碰撞尺寸时先 `body.destroy()` 再挂接，旧句柄的控制命令会抛出 `TIDE_STALE_HANDLE`。
- `sensor` 仅报告进入和离开。一次性拾取用 `addPickup(level, mesh, { onCollect(item, actor) { … } })`。首次进入会先撤销挂接并隐藏网格，再通知游戏。同一步有多人进入时只消费一次。HUD 在相机左上角绘制非负整数计数器，按首次设置的顺序排列。暂不支持文本排版或点击。

### 坡道、接地与回放

`input.on` 和 `onTick` 读到上一完整步的 `body.worldPosition` 和 `body.velocity`。本步按顺序提交命令，Rust 先更新重力速度，再用新速度推进位置并处理碰撞。提交后 SDK 更新网格，再分发事件。碰撞事件只记录冲击，持续接地可用射线判定。以半宽 0.38、半高 0.5 的车身沿 +X 上坡为例。

```ts
game.physics.attach(slope, { type: 'static', collider: 'ramp', uphill: '+x', size: [6, 2, 3.4] });
game.onTick(() => {
  const [x, y, z] = body.worldPosition;
  const hit = game.physics.raycast([x + 0.38, y, z], [0, -1, 0], { exclude: body, maxDistance: 5 });
  const grounded = !!hit && hit.normal.y > 0 && hit.distance < 0.501;
  if (grounded) chassis.rotation.z = Math.asin(-hit.normal.x);
});
```

[天穹突袭](../../examples/skybreak/README.md)将同一套角色操作用于浏览器与原生宿主。将胶囊中心设在地面上方 0.9，再用 `const heroBody = level.character(hero)`，每步调用 `heroBody.walk(game.input.axis())`，起跳调用 `heroBody.jump()`。运动平台由 `level.kinematic(deck, { size })` 创建，设置 `moveTo(x, y, z)` 即可带动乘客。见[物理接口](PHYSICS.md)和[多指输入与关卡资源](CONTROLS.md)。

想把同一角色用在第三人称动作游戏里，可以用 [`game.loadScene(layout, files)`](SCENES.md) 载入摆放清单，用 [`addThirdPerson(level, heroBody)`](THIRD-PERSON.md) 接管移动、朝向和跟随相机。在固定步调用 `rig.update()` 即可。用 [`model.animator(states)`](ANIMATION.md) 声明跑跳与受击的优先级，再用 [`addCombat(level, options)`](COMBAT.md) 处理护盾、蓄力和闪避。[完整关卡](../../examples/skybreak/main.ts)把四个接口接在一起。

[完整试车场](../../examples/ramp-yard/main.ts)和[四向查询约定](PHYSICS.md)说明坡脚、支撑点和边界。手柄、触控与键盘测试可直接录制合并后的动作。键盘和触控方向同时按住时，最后一个来源松开才释放。面板默认触发按下和松开两个边沿，`hold: true` 将按住状态保留到松手或取消。持续方向看 `held`，在固定步内检查一次性动作用 `pressed`，需要监听按键事件用 `input.on`。回放记录 `{ tick, action, pressed }`，从第 1 步起按顺序提交，参见[七跳动作](../../examples/puddle-pilot/perfect.json)。

## 角色、任务和存档

`Game` 默认只保存自定义 JSON 与用过的关卡组件。需要任务计数时，在创建时传入 `Goals`。下面沿用拾取示例的场景、相机与玩家。替换原有的 `new Game(...)` 并在启动前添加巡逻角色。靠近后按 E 推进任务。

```ts
import { Game, Goals, levels, physics, hud } from '@tide3d/engine';

const goals = new Goals().add('deliver');
const game = new Game({ scene, camera, systems: [levels, physics, hud], progress: goals });
const keeper = game.assets.spawn('keeper', () => new THREE.Mesh(new THREE.ConeGeometry(0.3, 1, 8)));
keeper.position.x = 1;
scene.add(keeper);
game.actors.add(keeper, {
  path: [[1, 0, 0], [3, 0, 0]],
  onInteract: () => goals.advance('deliver'),
});
game.input.on('interact', () => game.actors.interact(player));
```

- 巡逻点使用父节点局部坐标，交互按世界距离选择范围内最近的可见角色。`game.assets.load(key, loader)` 复用加载结果，`spawn(key, create)` 克隆模板并共享几何和材质。
- 存读档和重开使用同步接口。禁止在切关、其他存档操作或自定义存档回调中再次调用。恢复和重开先验证 JSON，再应用进度，重开最后写入存储。遇到失败时使用之前的快照恢复进度，并保留关卡存档。自定义 `restore` 必须接受自己的 `snapshot`，自定义存储须保证写失败时旧值不变。
- `const save = game.save({ checkpoint: 'dock' })` 保存任务计数和自定义 JSON。新游戏先声明相同任务，再用 `game.load(save)` 恢复计数并取回数据，可在挂接物理和启动前执行。`Game` 默认使用宿主提供的同步存储，也可传 `storage` 和 `saveKey` 指定存储与槽位。`game.load()` 读取该槽位，无存储时由调用方保管存档。关卡与物体由游戏代码重建。
- `game.worldPosition(object, target?)` 返回 Three 的 `Vector3`。多个挂点用 `game.worldPositions([hand, item])` 共享一次[场景查询](../../docs/scene-state.md)。只在显式查询或 `snapshot()` 时遍历场景并向 Rust 提交变更。首次全量，后续仅发送有变化的局部矩阵、父 ID、可见性及删除行。Rust 回传全部节点的世界矩阵和层级可见性。查询镜像独立于物理步和渲染桥。

默认槽位为 `tide3d.save.v2`。存档外层为 `{ version: 2, data, progress?, levels? }`。`progress` 仅在构造时指定进度源时出现。自定义进度源需要同步的 `initial()`、`snapshot()` 和 `restore(value)`。前两者返回可由后者恢复的 JSON，恢复前一次校验全部数据。切换到新格式时使用新的 `saveKey`。v1 档与进度配置不匹配的档都会拒绝，旧槽位由应用自行处理。

### 续玩与重开

先注册任务和关卡，再用这段代码替换下例的 `game.levels.go('dock')`。让存档和初值使用相同的数据结构。

```ts
const initial = { checkpoint: 'dock', cells: 1 };
let state = game.loadOr(initial);
game.levels.go(state.checkpoint);
game.afterPhysics(() => {
  if (game.input.pressed('restart')) {
    state = game.restart(initial);
    game.levels.go(state.checkpoint);
  } else if (game.input.pressed('save')) {
    game.save(state);
  }
});
```

- `loadOr(initial)` 恢复任务和关卡快照，返回存档数据的深拷贝。没有存档或存档数据为 `null` 时返回初值的深拷贝。读档不会写入槽位。损坏的 JSON 或存档外层格式会抛错。自定义字段和旧存档迁移由游戏负责。
- 先读档，再切关。为避免把两个时间点的任务和角色混在一起，`load()`、`load(snapshot)` 和 `loadOr(initial)` 在 `levels.go()` 或 `levels.clear()` 执行期间会抛错。旧代码若在关卡构造或退出回调中读档，请移到进入关卡之前或清理返回之后。参见[中继站简版](../../examples/relay-station/simple.ts)。
- `restart(initial)` 用初值覆盖当前槽位，重置可选的进度源，丢弃全部关卡快照，返回初值的深拷贝。全局 `tick` 继续递增，当前关卡保持运行，显式调用 `levels.go` 才会重建。请先重开再切关。在 `levels.go()` 或 `levels.clear()` 执行期间调用 `restart` 会在写入前抛错。初值必须是 JSON 数据。校验或同步写入失败会抛错并保留原有任务和关卡状态。没有存储适配器时只重置内存中的进度。
- `game.save(initial)` 和 `game.save(null)` 都会保存当前任务计数和关卡组件状态，参数只决定自定义数据。写入 `null` 后 `game.load()` 返回 `null`，槽位不存在时返回 `undefined`。删除槽位需由宿主或存储适配器另行处理。

## 动画、机关、界面与关卡

[《潮汐秘境》](../../examples/tide-vault/main.ts) 用一个脚本运行在四个宿主。`diver` 是通过静态导入取得的 GLB 字节。这里需要 `systems: [levels, physics, models, ui, audio]`。下面的代码放在异步初始化函数内。

```ts
const model = await game.models.load(diver);
scene.add(model.scene);
model.play('Idle');
game.onTick(() => model.play(game.input.held('right') ? 'Walk' : 'Idle'));

game.levels.add('dock', level => {
  const plate = new THREE.Mesh(level.own(new THREE.BoxGeometry(2, 0.1, 2)),
    level.own(new THREE.MeshBasicMaterial({ color: 0x33aaff })));
  level.add(plate);
  level.body(plate, {
    type: 'sensor',
    onEnter() {
      game.ui.label('objective', 'GATE OPEN', { color: 0x7bffe6, progress: 1 });
      game.audio.play('switch');
    },
    onExit() { game.ui.remove('objective'); },
  });
  level.onLeave(() => game.ui.remove('objective'));
});
game.levels.go('dock');
```

- 游戏宿主使用固定 r188 的 GLTFLoader 解析内含几何与动画的 GLB。禁止外链。原生端支持二进制 `bufferView` 内的 PNG/JPEG，按模型限制解码后的 RGBA 总量为 256 MiB，单边最多 4096。原生不接收图片 URI。解码失败会报告 `TIDE_GLB_IMAGE`，不会静默丢掉贴图。`play(name, { fade: 0.1 })` 按固定步更新 Three AnimationMixer，重复选择相同动作会继续播放。`stop()` 停止，`dispose()` 解除订阅并释放导入图的自有资源。
- `sensor` 是可反复经过的非阻挡区域，`onEnter` 和 `onExit` 收到动态物体的句柄。穿越时可在同一步送出两个事件，销毁不派发离开事件。
- `game.ui.label(id,text,options)` 更新单行位图。`anchor` 支持 `top-left`、`top-right`、`bottom`、`center`。`progress` 是 0 到 1 的比例。内置字形支持拉丁大写、数字与少量标点，其他字符回退到问号。可用 `remove(id)` 或 `clear()`。数字 HUD 与标签使用独立布局。
- `game.audio.play('pickup')` 等短音效在原生端进入独立混音线程，浏览器需要真实按键或触摸解锁。支持 `pickup / switch / hit / jump / portal / win`、`define(name, { frequency, endFrequency, duration, volume })` 和 `muted`。返回值表示成功排队，播放设备和权限会影响实际输出。
- 先异步加载资源，再同步执行 `game.levels.go(name)`。关卡构建函数通过 `level.add` 挂接场景，通过 `body`、`onTick`、`onLeave` 管理句柄和订阅。离开时逆序执行清理并清空 `level.assets`。`level.own(resource)` 用于关卡独占的可释放资源。保留在 `game.assets` 的对象可以跨关卡复用。构建异常会清理新关卡登记的资源，调用方对共享对象做的修改需自行恢复。`game.levels.clear()` 退出当前关卡。

## 给 Game 加可点击的中文面板

按钮需要 `ui` 系统和 `panelInput: true`。面板可用 `level.mount(panel, { anchor: 'bottom-right', width: 0.22, margin: 0.04 })` 贴靠右下角并保持像素比例。`game.ui.bounds(panel)` 在呈现后返回实际显示的归一化矩形。参见[锚点与边距](CONTROLS.md)和[蛙鸣莲池](../../examples/pond-lab/main.ts)。

启用 `touch: true, panelInput: true` 时，命中按钮的手指只发送按钮动作。其余手指在左半屏控制移动，右半屏触发 `interact`。数字坐标以左上角为原点。

字体可以通过 `import font from './panel.ttf'` 引入。在第一次绘制前 `await game.ui.registerFont(font)`，再用 `panel.text('出发', 8, 8, { size: 24 })`。TTF/OTF 字节由打包器内联，注册在当前宿主中生效。需要变更已有面板时重绘文字。未注册字体时 Web 使用浏览器字体，iOS 使用 Core Text，其他原生端查找系统字体。缺少字形时请提供覆盖目标语言的字体。

将面板挂到 `game.ui` 一次，普通渲染和截图都会带上它。构造 `new Game({ scene, camera, systems: [ui], panelInput: true, keys: { KeyD: 'drop' } })` 后，点击投递按钮或按 D 均触发 `drop`。同一动作可绑定多个键。面板内部按像素绘制，挂载位置按视口比例指定。

```ts
import { GamePanel } from '@tide3d/engine'

const panel = new GamePanel(380, 100)
  .rect(0, 0, 380, 100, 0x102646)
  .text('云港空邮', 22, 32, { size: 30 })
  .button('drop', 202, 16, 160, 68, {
    label: '投递', size: 26, color: 0x102646, background: 0xffc952,
  })
const unmount = game.ui.mount(panel, { x: 0.3, y: 0.8, width: 0.4, height: 0.16 })

```

用 `game.input.on('drop', callback)` 消费按键边沿。需要自定义手势时关闭 `panelInput`，用 `game.ui.hit(u, v)` 查询命中。离开关卡时调用 `unmount()` 和 `panel.dispose()`。面板由调用方持有，`game.ui.clear()` 移除全部挂载并清空标签。多个按钮重叠时，后挂载的面板及后登记的按钮优先。逻辑快照的 `ui` 字段仅包含 `label()`，可用任务计数和合成截图分别验证玩法和界面。

- `panel.clear()` 清空像素和按钮热区并保留挂载。重画后重新登记按钮。`text` 的 y 从行顶算。`button` 的 `label` 可省略。自己画好图形后，用 `panel.button('jump', 0, 0, 90, 64)` 只登记热区，也可以单独传 `{ hold: true }`。`background` 填背景。传 `label` 时文字自动居中并限制在按钮宽度内。锚定面板从首次渲染布局后开始接收点击，可用 `game.ui.bounds(panel)` 判断。
- 内置位图支持 `A–Z`、`0–9`、空格与 `/-:+.!?%`。小写先转大写，其他字形回退到 `?`。`scale` 默认 2，字间距 `gap` 默认等于 `scale`，单位为面板像素。含 n 个字符的直立单行文本宽度为 `n * 5 * scale + (n - 1) * gap`，高度为 `7 * scale`。
- 设置 `size` 可以使用宿主字体。Web 通过 Canvas2D 排字，桌面 QuickJS 使用本地字体和 Rust 字形绘制。字形和宽度会随宿主变化，中文覆盖取决于已安装的字体。缺少绘字接口时使用内置 5 × 7 位图，未收录字符显示问号。只使用 `scale` 可保持像素风格。单行文字支持 `align` 和 `maxWidth`，字体模式按最大宽度压缩，位图模式按整字截短。
- `panel.image(imageData, x, y)` 按原尺寸覆盖面板像素。可以传入 `getImageData()` 返回的 RGBA8 数据，用于小地图等动态内容。内容变化后再 `clear()` 并重绘，保持静态贴图可复用。
- [云港空邮](../../examples/sky-post/README.md)演示三个面板共享一个 `Game`，从起飞到暂停、投递、结算和重开。

## 短音效与位置播放

```ts
import latch from './clack.wav';
game.audio.load('latch', latch, { volume: 0.6 });
game.input.on('interact', () => game.audio.playAt('latch', door, { distance: 8 }));
```

使用仓库打包器导入 WAV 时得到 `Uint8Array`，新建 TS 模板自带资源类型。旧项目可加入[资源类型声明](../../examples/ramp-yard/assets.d.ts)。`load` 同步调用 Rust 解码，QuickJS 复用原生样本句柄，Web 复用 AudioBuffer。支持 8–96 kHz、1 或 2 声道、8/16/24/32 位整数 PCM 和 32 位浮点 WAV，最长 10 秒，RIFF 内容上限 8 MiB。混成单声道并重采样至 48 kHz。格式错误抛出 `TIDE_WAV`，重载失败保留原定义。

`playAt` 在触发时采集对象的世界位置。也接受 `Vector3` 或坐标三元组。默认从 `game.camera` 听，可设置 `game.audio.listener`。到达 `distance` 时幅度减半，默认 1。位置变化不会追踪已播放的声音。`play('latch', { volume: 0.5, pan: -1 })` 可指定声像，范围 −1 到 1。`remove('latch')` 撤掉定义，已排队的声音可继续播放。浏览器需要真实按键或指针手势解锁。无窗口模拟仍验证样本，播放返回 false。

## 给已有渲染循环加菜单、暂停和持续音

`GameSession` 管理一局的状态，保留原有游戏循环。资源就绪时调用 `ready()`，开赛时调用 `start()`。暂停期间继续绘制界面，只有 `playing` 为真时推进模拟。默认失焦自动暂停，显式 `resume()` 才继续。用 `finish()` 进入结算，`restart()` 重新开始，`menu()` 回到菜单。重复或不合法的状态转换返回 false。游戏负责重置自己的关卡和车辆。

```ts
import { GamePanel, GameSession, GameAudio } from '@tide3d/engine'

const run = new GameSession()
const sound = new GameAudio()
const panel = new GamePanel(200, 80)
  .rect(0, 0, 200, 80, 0x102030)
  .text('START', 44, 26, { scale: 4 })
  .button('start', 0, 0, 200, 80)

sound.start()
run.ready()
```

`panel.hit(x, y)` 接收面板内的像素坐标，返回动作名或 null。绘制前调用 `const detach = panel.overlay(scene, camera, bounds)`，在 `finally` 中调用 `detach()`。面板位置和尺寸用视口比例表示。可将同一组位置尺寸传给 `panel.hitViewport(u, v, bounds)`，直接按归一化画布坐标命中按钮。释放时调用 `panel.dispose()`、`run.dispose()` 和 `sound.stop()`。

`sound.sustain([{ wave: 'sawtooth', frequency: 120, volume: 0.07 }])` 更新连续音，`sound.sustain([])` 停止连续音且保留单次提示。支持 8 层正弦、锯齿、方波或噪声，同一槽的波形不变时保留相位。驾驶时可以用转速更新频率。浏览器需用户手势开启音频。返回值仅表示本次提交是否被接受。

[双端游戏入口](../../tools/three/reference/hill-game.ts)展示运行时接线，[比赛面板](../../tools/three/reference/race-ui.js)展示布局、命中检测和资源复用。

## Agent 宿主

宿主安装 `globalThis.__tideHost.createSimulation()`，每个游戏拥有独立的 [v2 模拟实例](../../docs/simulation-protocol.md)。回放时宿主在导入创作代码前设置 `__tideAgent = true`、`__tideSeed`。此时 `start()` 仅初始化并注册 `globalThis.__tideGame`，无需 DOM、渲染器或 GPU。种子由宿主应用于随机数序列，`game.seed` 记录其数值。

- `game.step([{ tick: 1, action: 'right', pressed: true }])` 同步推进一步。可以一次传入未来多步的事件，省略 tick 时排入下一步。`game.advance(seconds, events)` 接受宿主帧间隔并返回步数。两者均不触发绘制。
- `game.snapshot()` 按需遍历场景。对象 ID 在当前游戏内稳定，`position/visible` 为局部状态，`worldPosition/effectiveVisible` 来自 Rust。`sceneSync` 记录本次查询的访问节点、调用和字节，`changes.added/updated/removed` 按上次显式查询列出局部变更 ID。`events` 累计记录碰撞和拾取，`a/b` 指向参与对象 ID。诊断按错误码、对象、材质及属性去重，保留首次证据。模拟桥 `bridge.calls/bytes` 累计包含初始提交及双向 TypedArray 字节。场景上传和 GPU 计时由渲染器另行提供。
- `game.render(renderer)` 在渲染器就绪后绘制场景及 HUD，不推进模拟。材质的 roughness、metalness、opacity 超出 [0,1] 时，初始化、快照或渲染会记录 `MAT_RANGE`，默认拒绝绘制。仅显式传入 `{ diagnostic: true }` 才在绘制期间临时限制值域，随后恢复原值。修复后从 tick 0 重跑，核对诊断、事件和截图。

模拟命令按步批量发送至 Rust，回传挂接物体的全量状态。材质检查在 JS 侧执行。回放从起点重算，业务存档由游戏显式创建。当前 SDK 需要仓库提供的宿主适配，纯 Rust 游戏仍直接调用 Rust API。


### 代码生成的地块

手头已有静态物件的位置清单时，用 [WorldPartition](WORLD-PARTITION.md) 按 XZ 自动分格。每格可以使用 [StaticCluster](HLOD.md) 在近景细节和远景代理间切换。移动实体由模拟器单独推进。

[日冕航线](../../examples/helios-drift/README.md)按相机附近的地块生成塔群。`streamCells` 接收格宽、半径、创建回调、释放回调和可选的世界种子。下面的 `makeSector` 由作者提供，返回带有独立几何的 `InstancedMesh`。

```ts
import { streamCells } from '@tide3d/engine';

const city = streamCells(64, 3, (x, z, seed) => {
  const mesh = makeSector(x, z, seed);
  scene.add(mesh);
  return mesh;
}, mesh => {
  mesh.removeFromParent();
  mesh.dispose();
  mesh.geometry.dispose();
}, 3761);

city.update(player.position.x, player.position.z);
```

在模拟步中调用 `update`。半径 3 时常驻 49 格，只在跨格时同步创建与释放。格坐标用向下取整，离开后返回同一格将得到相同种子。创建失败时释放本次已返回的对象并保留旧集合，创建函数内部尚未返回的资源由创建者清理。`city.stats` 提供常驻数、累计创建数和释放数。用 `level.own(city)` 托管生命周期，或在退出时调用 `city.dispose()`。共享材质和玩家进度由关卡持有，异步加载资源沿用原来的区域管理。`new Bloom({ samples: 4 })` 对世界颜色目标开启 4 倍多重采样。`enabled` 关闭时保留线性目标和最终显示变换，辉光强度为零。
