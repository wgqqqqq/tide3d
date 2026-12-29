# 路网、路口让行与局部观察

`RoadNetwork` 定义 XZ 平面上的双向路网。`NetworkFlow` 在 Rust 中推进车队、安排路口通行和重新选路。Web 使用 Wasm，QuickJS 宿主直接调用原生 Rust。若沿一条闭合曲线行驶并需要双车道超车，参见 [Flow](FLOW.md)。

## 让两辆车穿过街区

将以下代码放在已有 `scene` 和 `game` 的模块中。第二秒开始临时封闭街区中央的一段路，十秒时恢复通车。

```ts
import * as T from '@tide3d/three';
import { RoadNetwork, NetworkFlow } from '@tide3d/engine';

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
- `roads.path(from, to, closed?)` 按直线边长返回最短路径，包含首尾节点，无路返回 `[]`。例中 `roads.path(3, 5)` 为 `[3, 4, 5]`。第一次调用时才创建预览规划器。同一路网复用开放和最近一次封路的路径表，交替查询这两种状态不会重建。调用 `roads.dispose()` 可释放预览缓存，之后仍可用 `path()` 按需重建。预览和释放均不影响已创建的车队或实际路况。车队自动选路，无需逐车查询。
- `closed` 是本步要双向封闭的**边下标**，每步传入同一下标即可保持封闭，省略或传 `-1` 即开放所有路段。已有通行权的车允许驶出，新车禁止驶入。每次只支持封闭一条边。

## 初始条件和路口规则

`from` 和 `to` 是车辆出生时所在路段的起终点，必须相邻。车辆先沿该方向行驶，然后在 `goal` 与初始 `from` 之间往返。`goal` 默认是 `to`，不能等于初始 `from`。例如要让车在起点和远方仓库之间往返，先取 `roads.path(start, warehouse)[1]` 作为 `to`，并将 `goal` 设为 `warehouse`。

- 最小车距 `gap` 默认 4 米。初始进度 `progress` 默认为路段中点，单位米，两端至少各留 `gap`。同向同路段的车辆相距至少 `gap`。只要有车，图中每条边都至少长 `3 * gap`。
- `speed` 是正的巡航速度，单位米/秒，上限为 `gap * 60`。车道相对中线向右偏移 `offset` 米，默认 1.35，范围 `0 <= offset < gap`。
- 每个路口一次只允许一辆车进入。出口空间不足会让车等待，连续等待最久的车优先，等待相同时优先放行 ID 较小的车。拥挤路网不保证限时排空。转向通过三次曲线插值，车距按纵向中心距计算，模型之间的物理碰撞需另行处理。
- 最多 512 个节点、100,000 个移动对象，这是输入范围。整数等长边用分层搜索建表，其他路网用 Floyd–Warshall 算法，后者的建表时间随节点数呈三次增长。两种表的大小都随节点数呈二次增长。车队保留开放和最近一次封闭的路径表。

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
- `flow.sync(body, roof, lights)` 将同一组矩阵写入一个或多个 `InstancedMesh`，设置各自的 `count` 并返回可见数量。每个网格容量需容纳整个窗口，零件的相对位置应提前烘焙到几何体。模型头朝局部 −Z，路面为 Y = 0。窗口移动时槽位可能改变，用 `flow.idAt(slot)` 读取稳定的创建下标。
- 支持批量矩阵的宿主每次传输 56 字节全局计数，再为每个可见实例传输 68 字节矩阵和 ID。`sync` 与 `idAt` 直接读取这份数据。首次读取当步 `flow.agents` 才会额外获取高精度状态并展开 JS 对象。快照按 ID 排序，含 `id, x, z, yaw, speed, from, to, goal, progress, trips`。获准过路口后路段立即切换，跨越中 `progress` 可为负。修改快照不会影响模拟。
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
