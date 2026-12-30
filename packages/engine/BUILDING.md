# 建造、分区与存档

使用 `addBuildSite(level, id, options)` 定义一个营地、可摆放家具的房间或防御阵地。建筑目录使用普通 three.js 对象。规则、标识和位置归建造区管理，材料由库存持有，静态盒体交给 Rust 模拟。

## 定义一个可以摆放和拆除的物件

```ts
import * as T from '@tide3d/three';
import type { Level } from '@tide3d/engine';
import { addBuildSite } from '@tide3d/engine/kits';

function setup(level: Level<'physics'>, player: T.Object3D) {
  const model = new T.Mesh(
    level.own(new T.BoxGeometry(3, 2, 1)),
    level.own(new T.MeshStandardMaterial({ color: 0xa6693c })),
  );
  model.position.y = 1;
  const site = addBuildSite(level, 'camp', {
    pieces: {
      wall: { model, size: [3, 2, 1], cost: { wood: 2 }, tags: ['shelter'] },
    },
    grid: 1,
    inventory: { wood: 2 },
    persist: true,
    blocked: p =>
      Math.abs(p.x - player.position.x) < p.width / 2 + 0.5 &&
      Math.abs(p.z - player.position.z) < p.depth / 2 + 0.5,
  });
  const at = () => [player.position.x, player.position.z - 3] as const;
  let turn = 0;
  level.onInput('interact', () => { turn = (turn + 1) % 4; });
  level.onTick(() => { site.preview('wall', at(), turn); });
  level.onInput('jump', () => {
    const wall = site.place('wall', at(), turn);
    if (wall) console.log(wall.id);
  });
  return site;
}
```

- `model` 是借用的静态模型，基点在地面中心，局部位移会保留。可用 `Group` 组合屋顶、门窗和火堆。请勿传入骨架角色。模板克隆共享几何和材质，模板的创建者负责释放。幽灵预览使用单独的材质，不占用物资、不挂碰撞体。`site.hide()` 关闭预览。
- `grid` 是吸附间距，`y` 是统一地面高度，默认分别为 1 和 0。位置可以传 `[x, z]` 或 `Vector3`。`turn` 每加一绕 Y 轴转 90°。`size` 是世界宽、高、深。模型尺寸由作者控制，旋转时占地与盒体自动交换宽深。`solid: false` 保留占地并禁用刚体。关卡根应保持单位变换。
- `site.check(key, at, turn)` 和 `site.preview(...)` 返回 `ok`、吸附后的坐标与尺寸。失败原因是 `inactive`、`occupied`、`blocked` 或 `resources`。占地仅检查本建造区的矩形，允许贴边。玩家、地形、水面和其他禁建区由同步纯函数 `blocked` 检查。
- `site.inventory.grant({ wood: 2 })` 加材料，`site.inventory.count('wood')` 读数量。`site.place(...)` 会重新校验，失败返回 `undefined`。成功后一次性扣费并返回含稳定 `id` 的记录，用 `level.find(record.id)` 取得模型。物理查询命中建筑盒体时，`hit.body.object.userData.buildingId` 对应相同的记录。`level.query('shelter')` 按标签找场内建筑。`site.buildings` 包括当前卸载的记录。`site.remove(record.id, { refund: true })` 拆除并返还材料，默认不返还。避免再维护一套同名资源余额。
- 首次物理提交以前查不到新盒体。`level.onReady(() => { ... })` 在下一次物理提交后执行一次，支持初始 tick 0、换关和注销。运行中增删建筑后，物理查询仍需等下次提交。不要每步重复注册。
- `site.setActive(false)` 卸下模型、标签和盒体，保留数量与位置。`site.setActive(true)` 只重挂表现和物理。`persist: true` 还会将 `site.snapshot()` 的内容注册到关卡存档。`const save = game.save({ hp: 8 })` 保存，`game.load(save)` 后调用 `game.levels.go('你的关卡名')` 重建，同名区域自动恢复。读取宿主保存的数据用 `game.load()`。保存后再重开会恢复该关进度，设计新一局时应选用未建造前的存档。所有持久化 ID 和目录键需稳定。当前不迁移变更过的目录和格距。

## 共享库存与独立账户

传普通对象时，组件持有自己的库存。传入已有 `Inventory` 时，两个组件读写同一个对象。以下示例让建造和道具消耗竞争同一块电池。场景中的 `model` 和当前关卡 `level` 由游戏提供。

```ts
import { addBuildSite, addRPG } from '@tide3d/engine/kits';

const bag = addRPG(level, 'pack', {
  items: { battery: {} },
  inventory: { battery: 1 },
});
const site = addBuildSite(level, 'tower', {
  inventory: bag.inventory,
  pieces: { relay: { model, size: [1, 1, 1], cost: { battery: 1 } } },
  persist: true,
});
const relay = site.place('relay', [0, 0]);
if (relay) site.remove(relay.id, { refund: true });
```

`bag.use('battery')` 与建造按调用顺序扣款。预览不占用电池。库存不足、创建失败或退款溢出都不会导致部分扣款。参见[中继站的实际用法](../../examples/relay-battery/relay.ts)。装备由 RPG 管理，无法作为通用材料消耗。RPG 的金币与经验也独立保存。

背包拥有这份库存，存档时由背包记录数量和转账序号。借用库存的建造点仅存自己的建筑，`snapshot().inventory` 为 `null`。加载时须按相同的所有权关系重建。当前接受 RPG v3 和建造 v2 快照，不自动迁移旧档。

需要独立账户时可以直接使用 `Inventory`。下面两份库存由关卡分别保存，不依赖背包或建造。

```ts
import { Inventory } from '@tide3d/engine';

const depot = new Inventory({ wood: 4, ore: 2 });
const pack = new Inventory();
for (const [id, store] of [['depot', depot], ['pack', pack]] as const) {
  level.persist(id, { save: () => store.snapshot(), restore: saved => store.restore(saved) });
}
depot.transferTo(pack, { wood: 2, ore: 1 }, 1);
```

- `count(id)` 缺省为 0，`has(cost)` 检查全部材料，`spend(cost)` 不足时返回 `false`。用 `grant(amounts)` 发放材料。数量只能是非负安全整数。含零数量的项目不写入快照。
- `transferTo(target, amounts, sequence?)` 先检查全部余额和上限，再同时提交两边的变化。序号可省略。使用时，它是每个转出账户的单调递增正整数。失败不消耗序号。成功后同一转出账户使用相同或更小序号会返回 `false`。需要一起保存并恢复转出和转入账户。
- `grant` 和 `spend` 可传第二个同步函数作为提交前的操作。函数抛错时余额不变，禁止在其中再次修改该库存。回调负责清理自行创建的外部对象。异步订单需先在游戏层处理。

## 每个实例自己的状态

把需要跟着建筑一起保存和移除的少量字段放进 `state`。同一模板的各个实例独立更新。下面的 `panel` 是普通的 three.js 模型，`level` 是当前关卡。可选的 `navigation` 在[导航网格](NAVIGATION.md)上登记实体建筑的占地。

```ts
import { NavGrid } from '@tide3d/engine';
import { addBuildSite } from '@tide3d/engine/kits';

const grid = level.own(new NavGrid(21, 21));
const site = addBuildSite(level, 'workshop', {
  pieces: {
    panel: {
      model: panel, size: [3, 2, 1],
      state: { charge: 4, label: 'west' },
      onSync(model, state) {
        model.scale.y = Number(state.charge) / 4;
      },
    },
  },
  navigation: { grid, origin: [-10, -10] },
  persist: true,
});
const item = site.buildings[0] ?? site.place('panel', [3, 0]);
if (item) site.setState(item.id, { charge: 2 });
```

- `item.state` 是当前只读值。`setState(id, patch)` 只接受声明过的同类型字段，支持有限数值、布尔值与字符串。找不到 ID 时返回 `false`。请把玩法规则留在游戏中。
- `onSync(model, state, building)` 接收该实例的模型克隆。首次放置、恢复、重挂与字段变化时同步执行。应只根据传入数据更新局部表现，避免在回调中累加、播放一次性音效或更改站点。共享材质和几何不要直接修改。外观缩放不改变占地或静态盒尺寸。
- `site.mounted` 只列出挂载中的建筑，`site.buildings` 包含休眠记录。`setActive(false)` 会清除模型、盒体和占用，但可继续读写状态。`remove(id)` 永久移除整条记录。`persist: true` 由 `game.save` 统一捕获，未提供状态字段的建筑获得默认值。激活状态由区域加载逻辑决定。需要记住所在区域时，把它随游戏数据保存，重建时传 `active`。
- `navigation.origin` 表示格 (0, 0) 的中心。`cellSize` 默认为 1。按建筑在 XZ 平面的实际矩形覆盖所有有面积相交的格，裁剪到网格以内。`navBlock: false` 可让导航忽略某件实体。`solid: false` 只有建造占地。手工地形与其他物件的重叠阻挡在释放后仍保留。网格更新是即时的，物理变化在下次固定步提交后可查。普通场景节点可直接用 [level.barrier](SCENES.md)。

## 一次管理多个流送区域

单个位置切场景见 [AssetStream.slot](STREAMING.md)。以下每个区域都对应一个 `SceneAsset`。`eastLayout`、`westLayout` 是使用互不重复节点 ID 的 [SceneLayout](SCENES.md)，`kit` 为已导入的 GLB 字节。

```ts
import { AssetStream } from '@tide3d/engine';

const bank = level.own(new AssetStream({ budgetBytes: 4 * 1024 * 1024 }));
const east = bank.define('east', () => game.loadScene(eastLayout, { kit }), { bytes: 65536 });
const west = bank.define('west', () => game.loadScene(westLayout, { kit }), { bytes: 65536 });
const map = bank.regions(level, { radius: 30, retain: 36, preload: 48, concurrency: 2 });
map.add(east, [20, 0]).add(west, [-20, 0]);
level.onTick(() => {
  map.update(player.position);
  site.setActive(!!map.get('east'));
});
```

`update` 根据 XZ 距离调度，先激活近处，再预热附近。挂载距离 ≤ radius，已挂载区域超过 retain 才退场，外围至 preload 只尝试预热。相邻区域可以同时活跃。预热结果受缓存预算影响，已被回收的内容在正式进入时会再请求。并发限制统计区域请求，内部依赖可并行加载。离开范围会取消没开始的任务，晚到的旧请求不会生成物体。`map.stats` 有 active、running、queued 和 failures，`map.retry(key)` 重试失败项。流送不会暂停固定步，业务逻辑需在实际挂载后才开放入口。按加载时序进行游戏回放时，需另行记录资源就绪事件。

[双岛专项](../../examples/frontier-lab/README.md)将一个可持久化建造区与两个独立的地标区域组合。当前在 SDK 侧扫描显式注册的区域，适用于数量有限的分区。源文件随游戏打包，网络调度和自动世界切块还未接入。
