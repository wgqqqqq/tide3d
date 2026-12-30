# 路网、路口让行与局部观察

`RoadNetwork` 定义 XZ 平面上的双向路网。`NetworkFlow` 在 Rust 中推进车队、安排路口通行和重新选路。Web 使用 Wasm，QuickJS 宿主直接调用原生 Rust。若沿一条闭合曲线行驶并需要双车道超车，参见 [Flow](FLOW.md)。

仅需匀速回绕的独立视觉实例可使用 [GpuFlow](../../docs/gpu-autonomous.zh-CN.md)，无需创建路网。需要路权、避让、改道或游戏态查询时，使用下面的 Rust 车队。

## 让两辆车穿过街区

将以下代码放在已有 `scene` 和 `game` 的模块中。第二秒开始临时封闭街区中央的一段路，十秒时恢复通车。

```ts
import * as T from '@tide3d/three';
import { RoadNetwork, NetworkFlow } from '@tide3d/engine/kits';

const roads = RoadNetwork.grid(3, 3, 20);
const bridge = roads.edges.findIndex(([a, b]) => a === 4 && b === 5);
const flow = new NetworkFlow(roads, {
  agents: [
    { from: 3, to: 4, goal: 5, speed: 8 },
    { from: 5, to: 4, goal: 3, speed: 7 },
  ],
});
const cars = new T.InstancedMesh(
  new T.BoxGeometry(1.4, 1, 3).translate(0, 0.5, 0),
  new T.MeshBasicMaterial({ color: 0xff7555 }),
  2,
);
scene.add(cars);
flow.sync(cars);
game.onTick(({ tick }) => {
  flow.step(tick >= 120 && tick < 600 ? bridge : -1);
  flow.sync(cars);
});
```

- `grid(列数, 行数, 间距)` 以原点居中，间距默认 20 米。节点下标先沿 +X 再沿 +Z 递增，每个节点依次添加通向 +X、+Z 邻居的边。
- 自定义图使用 `new RoadNetwork({ nodes: [{ x: 0, z: 0 }, { x: 16, z: 8 }], edges: [[0, 1]] })`。节点和边都从 0 编号。允许孤立节点，不允许自环、重边或长度小于 0.000001 米的边。
- `roads.path(from, to, closed?)` 按直线边长返回最短路径，包含首尾节点，无路返回 `[]`。例中 `roads.path(3, 5)` 为 `[3, 4, 5]`。第一次调用时才创建预览规划器。同一路网复用开放和最近一次封路的规划器。调用 `roads.dispose()` 可释放预览缓存，之后仍可用 `path()` 按需重建。预览和释放均不影响已创建的车队或实际路况。车队自动选路，无需逐车查询。
- `closed` 是本步要双向封闭的**边下标或下标数组**。每步传入完整集合，省略、传 `-1` 或 `[]` 即开放所有路段。已有通行权的车允许驶出，新车禁止驶入。

## 跨区连续运行与同时封路

将相邻地块的道路连成一张图，由世界持有路网和车队。视图只负责选择要显示的实例。卸载西区网格后，无需将移动对象移入新模拟器。以下路网有两条平行通道，封一条时会绕行，同时封闭时两侧断开。

```ts
const network = RoadNetwork.grid(5, 2);
const fleet = new NetworkFlow(network, {
  agents: [{ id: 'bot-1', from: 0, to: 1, goal: 4, speed: 12 }],
});
const cuts = network.edges.flatMap(([a, b], i) =>
  a % 5 === 1 && b % 5 === 2 ? [i] : [],
);
const east = { minX: 20, maxX: 50, minZ: -15, maxZ: 15 };

network.path(0, 4, cuts); // []
fleet.advance(120, cuts, east);
fleet.stats.stranded;     // 1
fleet.get('bot-1')?.x;    // -24，处于西侧且未进入观察窗口
fleet.step([], east);     // 重开，两侧重新连通
```

- 单张图的 `path`、`step` 和 `advance` 接受相同的封闭集合。小图的 `nextLanes` 也接受这组参数。重复项和顺序不影响结果。SDK 对比集合内容，数组原地修改也能生效。多边表只在变更时通过一份 `Uint32Array` 交给宿主。固定步原子替换整组路况，复用开放和最近一次绕行的规划器，观察窗口不触发重建。
- 已驶入路段或取得路权的对象可能仍占用封闭路段，见 `occupants`。无可达后续路径的对象计入 `stranded`，到达安全距离后等待，开放时继续。具名路网快照记录当前封闭集合，恢复后仍须在下一步传入希望保持的路况。
- 纯 Rust 用 [Network::step_closed](../../crates/tide3d-world/src/network.rs)、`route_avoiding`、`next_lanes_avoiding` 和 `prepare_closures`。当前权威拓扑常驻内存，卸载场景不会卸载道路。独立 `regions` 副本不互通，副本与 `GpuNetworkFlow` 仍只支持单边封闭。

## 点选、跨视图追踪和存档

为每个移动对象指定唯一的字符串 `id`，即可在切换观察范围、重建网格或重排声明后继续追踪。以下示例使用同一路网上的两台分拣机器人。

```ts
import { NetworkFlow, RoadNetwork } from '@tide3d/engine/kits';

const road = RoadNetwork.grid(3, 1);
const agents = [
  { id: 'bot-A', from: 0, to: 1, goal: 2, speed: 12 },
  { id: 'bot-B', from: 2, to: 1, goal: 0, speed: 12 },
];
const flow = new NetworkFlow(road, { agents });
const selected = flow.keyAt(0); // 点选时传入当前网格的 hit.instanceId
flow.step(-1, { minX: 0, minZ: -5, maxX: 20, maxZ: 5 });
flow.keyAt(0);          // bot-B，当前可见槽位变了
flow.get(selected)?.x;  // bot-A 还在推进，约 -9.8
const save = flow.snapshot();
flow.dispose();

const next = new NetworkFlow(road, { agents: [...agents].reverse() }, save);
next.get(selected)?.x;  // 仍为 bot-A，恢复当步的权威坐标
next.dispose();
road.dispose();
```

- `flow.keyAt(slot)` 将**最新观察**的实例槽位映射到持久 ID。只在 `flow.sync(mesh)` 后、下一次观察或步进前用当前命中的 `instanceId` 查询它。在场景中长期保存返回的字符串。数字 `flow.idAt(slot)` 和 `agent.id` 是当前模拟器内部下标，重建后可能变化。
- `flow.get(key)` 按 ID 查找固定步提交的单个位姿，未知 ID 返回 `undefined`。只读回这一个对象的 11 个双精度数，即 88 字节，窗口外也能查。不会改变时间或当前可见集合。批量读取可见对象仍用 `flow.agents`，其中 `agent.key` 对应字符串 ID。
- `id` 必须全部填写或全部省略。每个 ID 非空，UTF-8 编码最多 256 字节，无首尾空白和控制字符。同一命名路网内不可重复。具名与匿名方式的让行规则相同，只有等待时长相等时，具名对象按 ID 的 UTF-8 字节序优先，匿名对象按创建下标优先。多区域副本和 `GpuNetworkFlow` 暂不支持具名对象。
- `flow.snapshot()` 返回不透明字符串，直接保存，无需解析其中数字。恢复时保持图的节点和边顺序、车道参数、每个 ID 的出生设置不变，允许移动对象数组重排，也可以更换观察范围。Rust 恢复步数、封路、转弯、行程次数、等待时长与速度，根据位置重建队列、路口占用和路径表。下一步继续传入当前封路指令，省略时将重新开放。清单不一致、版本不符及无效车道或冲突预订均会抛错。
- 玩家当前选中的 ID、其他系统状态和游戏输入由应用单独保存。需要实际签收时，把 `flow.get(key)` 的位置交给 [Delivery](DELIVERY.md)，将两份快照保存在同一模拟步。此接口不保存渲染对象或完整游戏。
- 纯 Rust 使用 [Network::identify](../../crates/tide3d-world/src/network/checkpoint.rs)、`get` 和 `snapshot`。通用 ECS 的 [World::bind_identity](../../crates/tide3d-world/src/identity.rs) 及 `entity_for_identity` 可将同一应用 ID 关联到当前存活的带代际句柄。解绑场景对象不影响身份，销毁实体释放绑定，旧句柄不会指向后来复用槽位的对象。

## 初始条件和路口规则

`from` 和 `to` 是车辆出生时所在路段的起终点，必须相邻。车辆先沿该方向行驶，然后在 `goal` 与初始 `from` 之间往返。`goal` 默认是 `to`，不能等于初始 `from`。例如要让车在起点和远方仓库之间往返，先取 `roads.path(start, warehouse)[1]` 作为 `to`，并将 `goal` 设为 `warehouse`。

- 最小车距 `gap` 默认 4 米。初始进度 `progress` 默认为路段中点，单位米，两端至少各留 `gap`。同向同路段的车辆相距至少 `gap`。只要有车，图中每条边都至少长 `3 * gap`。
- `speed` 是正的巡航速度，单位米/秒，上限为 `gap * 60`。车道相对中线向右偏移 `offset` 米，默认 1.35，范围 `0 <= offset < gap`。
- 每个路口一次只允许一辆车进入。出口空间不足会让车等待，连续等待最久的车优先，等待相同时按上面的 ID 规则放行。拥挤路网不保证限时排空。转向通过三次曲线插值，车距按纵向中心距计算，模型之间的物理碰撞需另行处理。
- `NetworkFlow` 单图最多 8,192 个节点、131,072 条双向边和 100,000 个移动对象。这些是输入范围，实际帧耗取决于路口密度、目的地分布与封路频率。

## 大图选路和远场决策

跨区交通使用**同一张图**。传入 XZ 世界坐标的观察窗口，就能同时限定输出范围和启用远场直行判断。窗口可以跟随任意关注点，不依赖渲染器或相机。

```ts
const roads = RoadNetwork.grid(32, 32);
const view = { minX: -64, minZ: -64, maxX: 64, maxZ: 64 };
const agents = [{ id: 'unit-1', from: 0, to: 1, speed: 10, goal: 1023 }];
const flow = new NetworkFlow(roads, { agents, view });
flow.step(-1, view);
const tracked = flow.get('unit-1'); // 窗口外仍可按 ID 读取
const skipped = flow.cruising; // 上一个固定步省去跟车和路口判断的数量
```

- **选路**。最多 512 点时预建全点对表，可调用 `nextLanes()`。超过 512 点时请用 `path()`。Rust 给道路建立邻接表，封路时重新标注连通分量。封路时按目的地分组统计改道，同一目标在前后两套路况中各查一次树。每个路况最多缓存 128 棵目的地反向最短路树，按插入顺序淘汰。整数等长边用 BFS，其他边用 Dijkstra，节点编号决定等距路径的稳定遍历顺序。每棵树按每点 2 字节存下一跳，8,192 点时单个路况的树数据至多 2 MiB。频繁改变封路或分散到大量目的地仍会产生重新搜索的成本。
- **决策**。只有当关注窗口外的对象未来 8 步都不会进入窗口、遇到路口或追上突然停止的前车时，Rust 才能复用直行判断。其他对象逐步决策。每个对象依然按 60 Hz 推进位置、等待、占用和送达状态。每步仍遍历整个车队。关注窗口变化或恢复存档时重新判断，省略关注窗口则全量决策。纯 Rust 调用 `Network::step_in` 和 `poses_in`。
- **独立验证**。构建 SDK 后在 macOS 执行 `node tools/three/reference/network-scale.mjs`，用同一张 1,024 点图检查 1,000 个命名对象在封路、倒序恢复和重开后的快照。对比 Node/Wasm 全量决策、Node/Wasm 分层、WebGPU 页面和无头 QuickJS 的分层结果。两个渲染宿主各在最后全量观察并提交一帧，检查实例数和绘制调用。独立区域副本和 `GpuNetworkFlow` 的限制保持原样。

## 只同步需要的实例

```ts
const view = { minX: -12, minZ: -12, maxX: 12, maxZ: 12 };
const stats = flow.observe(view);
flow.sync(cars);
for (let i = 0; i < stats.visible; i++) {
  const id = flow.idAt(i);
  // 用稳定的 id 选择每辆车的颜色或标记。
}
```

- `flow.step(closed, view)` 推进一个 60 Hz 固定步。`flow.advance(count, closed, view)` 用同一封路状态连续推进 1–120 步，只返回最后一步的观察结果。封路切换时分开调用。旧版已支持路网的宿主会退回多次 `step`。
- `flow.observe(view)` 只观察，不改变时间和道路状态。可在创建时通过 `{ agents, view }` 限制首次观察范围。每次调用独立指定窗口，省略时返回全部。矩形边界包含在内，窗口外仍在模拟。
- `flow.sync(body, roof, lights)` 将同一组矩阵写入一个或多个 `InstancedMesh`，设置各自的 `count` 并返回可见数量。每个网格容量需容纳整个窗口，零件的相对位置应提前烘焙到几何体。模型头朝局部 −Z，路面为 Y = 0。窗口移动时槽位可能改变，用 `flow.idAt(slot)` 读取当前模拟器的创建下标，跨重建时使用 `flow.keyAt(slot)`。
- 单图未绑定且省略独立绘制窗口时，支持批量矩阵的宿主每次传输 56 字节全局计数，再为每个可见实例传输 68 字节矩阵和 ID。`sync` 与 `idAt` 直接读取这份数据。首次读取当步 `flow.agents` 才会额外获取高精度状态并展开 JS 对象。快照按 ID 排序，含 `id, x, z, yaw, speed, from, to, goal, progress, trips`。获准过路口后路段立即切换，跨越中 `progress` 可为负。修改快照不会影响模拟。
- 切关或重开时停止对应的更新，调用 `flow.dispose()`。网格、材质及几何体仍由调用方管理。

`step`、`advance`、`observe` 返回与 `flow.stats` 相同的计数。只有 `visible` 受窗口限制。

| 字段 | 含义 |
| --- | --- |
| tick | 已推进的固定步数 |
| delivered | 已获准通过目标路口的累计次数，包含返程 |
| waiting | 本步受阻减速或停车的数量 |
| stranded | 从下一路口无法继续前往目标的数量，可能仍在行驶 |
| rerouted | 发生封路时，下一跳从一条可行路线变成另一条的累计次数 |
| occupants | 当前仍占用封闭路段的数量 |
| violations | 封闭后新增驶入的累计次数 |
| visible | 本次返回的实例数 |

## 让 Rust 直接绘制单张路网

用 `flow.bind(body, lights)` 让多个网格借用同一份 Rust 位姿。每个网格绘制相同的一组实例，零件偏移烘焙到几何体中。下面的例子让玩家附近的对象逐步决策，同时画出整张图。也可以把最后一个参数换成一个更大的绘制矩形。

```ts
const near = { minX: -40, minZ: -40, maxX: 40, maxZ: 40 };
const flow = new NetworkFlow(roads, { agents, view: near }).bind(body, lights);
game.onTick(() => {
  const stats = flow.step(-1, near, null);
  // stats.visible 为每个网格选中的实例数，flow.cruising 为复用直行判断的对象数。
});
```

- 单图 `step(closed, view, drawView)` 与 `advance(count, closed, view, drawView)` 用 `view` 限定近场决策。`drawView` 省略时沿用 `view`，传 `null` 绘制全部，传矩形单独筛选。`observe(view)` 只改绘制窗口。绘制选择决定 `visible`、`idAt`、`keyAt` 和 `agents`，不影响路况、时钟、`get(key)` 或存档。独立区域副本仅支持原有的单一绘制窗口。
- 单图构造时有一次普通观察，传入 `options.view` 可缩小首次返回的矩阵包。`bind` 在当前步复用已有选择，不推进模拟。之后每次观察或步进，Rust 保留可见槽位及平面位姿，所有部件共享。指定独立 `drawView` 的未绑定车队也用这条路径，可按需通过 `sync` 取回矩阵。
- 每个网格都要能容纳全部对象。一次绑定所有部件，支持网格整体变换和标准材质，不支持逐实例颜色、变形目标或自定义着色器。绑定期间由车队维护实例数和变换，禁用网格级视锥剔除。不要改写实例属性或 `count`。JS 的 `instanceMatrix` 不随模拟更新，依赖它的 `getMatrixAt`、包围盒和射线拾取无法反映当前位置。
- 使用 JS 矩阵时，先 `flow.unbind()`，再调用 `flow.sync(body, lights)`。解除绑定会还原全部网格的剔除选项并将实例数清零。切关时先停止更新，再调用 `flow.dispose()` 解除绑定并释放模拟。网格资源由调用方释放。区域车队也遵循同一套绑定和释放规则。

## 绘制独立区域副本

当车辆共用一个模型和材质时，传入 `regions` 并调用一次 `bind()`。下面的例子让两个街区共用同一份路网。第二个街区的车辆以八成速度行驶。

```ts
import * as T from '@tide3d/three';
import { RoadNetwork, NetworkFlow } from '@tide3d/engine/kits';

const roads = RoadNetwork.grid(3, 3, 20);
const agents = [
  { from: 3, to: 4, goal: 5, speed: 8 },
  { from: 5, to: 4, goal: 3, speed: 7 },
];
const regions = [
  { id: 'west', x: 0, z: 0 },
  { id: 'east', x: 60, z: 0, speedScale: 0.8 },
];
const cars = new T.InstancedMesh(
  new T.BoxGeometry(1.4, 1, 3).translate(0, 0.5, 0),
  new T.MeshBasicMaterial({ color: 0xff7555 }),
  agents.length * regions.length,
);
scene.add(cars);
const flow = new NetworkFlow(roads, { agents, regions }).bind(cars);
const repair = { region: 'east', edge: 0 };
game.onTick(() => flow.step(flow.stats.tick < 120 ? repair : -1));
```

- 每个区域复制一套初始车辆与路口状态，区域之间互不通车。坐标以米计，`speedScale` 默认为 1，缩放后的速度仍须满足车速上限。总车数最多 100,000，稠密路网还受路口队列表容量限制。只用一个街区时可传 `regions: [{ x: 0, z: 0 }]`。
- `step` 和 `advance` 推进全部区域。`{ region: 'east', edge: 0 }` 按名称封路，交换声明顺序仍作用于同一区域。区域名称可选，在车队内必须唯一且非空。一次只能封闭一个区域的一条边，更换目标会重开上一条边。传数字沿用旧行为，指定第一个区域的边。省略或传 `-1` 全部开放。
- 观察窗口按加上区域偏移后的 XZ 坐标筛选，在网格自身或父节点的变换之前应用。车辆 ID 为区域下标乘每区车辆数再加区域内的初始下标，同一车队内保持稳定。新建车队时调整声明顺序会改变车辆 ID。原生宿主可并行推进独立区域。用 `flow.workerCount` 查看最近一次推进的线程数上限，渲染完成后用 `flow.exportWorkerCount` 查看最近一次实例导出的上限。`flow.workerLimit` 是调度器允许的上限。这些值不代表实际同时占用的核心数。Web 当前串行运行，可用 `parallel: false` 在原生端强制串行。

## 读取传输量

绑定单图、指定独立绘制窗口的单图和区域车队，每次观察都返回 9 个双精度数。`stats.moving` 统计全局移动对象数，`stats.summaryBytes` 固定为 72 字节。`stats.poseBytes` 每次观察后清零，记录随后显式读回的位姿数组字节数。单图向 Rust 发送两个窗口共 64 字节，另计封路变更和标量参数。存档字符串不计入位姿字节。

| 调用 | 从 Rust 读回的位姿数组 |
| --- | --- |
| 单图 `idAt` 或 `keyAt` | 0 字节，只返回一个槽位对应的数字 ID |
| 单图 `get(key)` | 每次命中 88 字节，未知 ID 为 0 |
| 首次 `agents` 或区域车队首次 `idAt` | 56 + 88 × 可见数字节，同一次观察内缓存 |
| 未绑定时首次 `sync` | 64 × 可见数字节，同一次观察内所有网格复用 |

渲染后查看 `renderer.info.tide.boundBatches` 和 `boundInstances` 统计全部直连批次与提交实例数。`regionBatches` 和 `regionInstances` 单列独立区域副本。同一对象的多个部件分别计数，屏幕上实际覆盖像素的对象数需另测。观察或网格变换变化时，渲染器为每个直连批次传递一个 64 字节的父变换。整帧的 `transferBytes` 还包含其他渲染数组，不含模拟摘要、标量参数和 Rust 到 GPU 的实例上传。`instanceBytes` 单独统计本帧上传至 GPU 的实例数据。

构建 Web SDK 后，在 macOS 执行 `node tools/three/reference/network-live.mjs`。同一张 1,024 点图在无头 WebGPU 和离屏 Metal 上各用 `sync` 和 `bind` 连续绘制 360 帧，每帧推进一步、提交 1,000 个实例。第 180 步两端互换存档，在新进程中倒序重建后继续 180 步。脚本对照全量决策的每步计数、存档和末帧像素，分列位姿读回、渲染桥接与 GPU 上传。重启会重新计算远场直行条件，因此 `cruising` 单独对照两次恢复，不要求与未中断运行相同。

### 直连实例的 GPU 数据格式

对绑定的车队，运行时根据可见数量和设备能力自动选择格式。无需在游戏里选择 GPU 后端。

| 路径 | 适用条件 | 每个更新实例的上传量 |
| --- | --- | ---: |
| 平面姿态 | 至少 512 个提交实例，网格世界矩阵为单位矩阵，设备支持对应计算及缓冲区容量 | 每批最多 16 字节 × 提交数 |
| 完整矩阵与颜色 | 其他情况，包括父节点变换和小窗口 | 68 字节 |

平面姿态只传 X、Z 位置与朝向，GPU 在剔除和绘制前展开矩阵，单独配置批次材质槽。实例记录的上传量降低约 76%，重建矩阵会增加 GPU 计算和缓冲区占用。静止帧可跳过上传。切换窗口或父节点变换后，同一网格可自动切换格式。即使绘制走 `Direct`，展开姿态也可使用计算着色器。

原生对照可在创建渲染器前设置 `TIDE_INSTANCE_STREAM=dense` 保持完整矩阵，或设为 `planar` 取消数量门槛。设备、父变换与数据格式限制始终生效。默认值为 `auto`。

原生自动模式对 512 至 4095 条平面记录直接使用无损差分。从 4096 条起，按批次采样全量、无损差分、GPU 预测修正和分片差分的 CPU 成本。预算接近时选有效载荷小的方案。兼容的 WebGPU 路径继续使用无损差分。批次和材质变更会另写 8 字节配置。预测完全命中时可以不上传位姿，Rust 仍生成和核对权威结果。正常使用无需配置。开发时可设 `TIDE_INSTANCE_STREAM=parallel` 固定分片编码，小批次仍在主线程执行。详见[工作原理与测量边界](../../docs/alpha-2-parallel.zh-CN.md)。

全区绑定在首次请求后把下一次位姿输出合入固定步。追帧时仅输出最后一步。切换到局部窗口仍推进所有区域，按实际可见集导出。未绑定、设备缺少计算能力、非单位父变换和小批次维持普通路径。

在仓库根目录构建 Web 后运行 `node packages/three/stream-check.mjs`。需要可用的 Playwright、Chrome 和 WebGPU。脚本将 4096 个实例的窗口切换、平移回退、原地恢复和 [Flow](FLOW.md) 坡道直连与显式矩阵拷贝对照，结果写入 `target/stream-check/`。
