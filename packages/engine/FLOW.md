# Flow · 在环线上跟随、超越和让行

用 [Route](ROUTE.md) 把 three.js 曲线变成沿线坐标。`Flow` 持有一组在双车道环线上同向移动的对象。它只认识里程、车道、速度和临时关闭的区间。比赛怎么算圈、仓库如何处理订单，都由游戏决定。

下面的例子放在已有 `game` 和 `scene` 的模块中。两个方块沿同一条车道出发，后方的快车可向左超越。第 3 到 8 秒关闭右道的一段。

```ts
import * as T from '@tide3d/three';
import { Flow, Route } from '@tide3d/engine/kits';

const route = new Route(new T.CatmullRomCurve3([
  new T.Vector3(-24, 0, -16), new T.Vector3(24, 0, -16),
  new T.Vector3(24, 0, 16), new T.Vector3(-24, 0, 16),
], true));
const flow = new Flow({
  length: route.length,
  zone: { start: 45, end: 65, side: 1 },
  agents: [{ s: 16, side: 1, cruise: 5 }, { s: 0, side: 1, cruise: 12 }],
});
const carts = new T.InstancedMesh(
  new T.BoxGeometry(1.4, 1, 2), new T.MeshStandardMaterial({ color: 0xff6436 }), 2,
);
scene.add(carts);
flow.bind(carts, route);
game.onTick(({ tick }) => {
  flow.step(tick >= 180 && tick < 480);
});
```

- `Flow` 在 Web 使用 Rust/Wasm，在 QuickJS 宿主使用原生 Rust。按 60 Hz 固定步调用一次 `step`。`step(true)` 需要预设一个不跨接缝的 `zone`，区间为左闭右开。`step()` 默认放行。入口禁止新增通行，既有占用者可离开。密集车流可能等到重新开放，未保证限时排空。
- 里程 `s` 向前累加，允许负数发车和多圈。速度用米每秒，初速 `speed` 默认 0，巡航速度 `cruise` 须为正。`side` 沿前进方向左为 -1，右为 1。变道过程中 `side` 为目标道，`x` 为实际横向位置。`id` 是创建时的数组下标。
- 两道距中线各 `offset` 米，默认 1.8。`gap` 默认 4.5 米，限制同道纵向中心距，**请按车身和弯道调整**。变道期间占两道。`acceleration` 默认 8 米/秒²，`changeSeconds` 默认 0.75 秒。减速可立即生效。两个物体即使沿线分开，弯道内侧仍可能相交。另行处理刚体碰撞。
- 返回的 `stats` 中，`passes` 统计累计纵向次序交换，`changes` 统计变道，`waiting` 包含受阻减速和停车，`violations` 计封道闯入，`visible` 是本次返回的数量。`flow.agents` 是当前快照，写它不会改变 Rust 世界。
- `flow.step(closed, { start, span })` 按里程只读回一个窗口，窗口可以绕过接缝。全部对象照常模拟。`flow.observe({ start, span })` 可在不推进时间的情况下重选。省略窗口时取全部，`span: 0` 只读计数。实例槽位随窗口变化，持久引用用 `id`。
- `flow.sync(mesh, route)` 写入本次窗口的矩阵并返回数量。模型头朝局部 -Z，原点在路面。使用同一坐标系、匹配长度的闭合 Route，至多 65,536 段。实例容量须容纳可见对象。相同窗口的多个批次如底盘、车灯可复用矩阵计算。切关或重开时调用 `flow.dispose()`，几何和材质仍由调用方管理。
- 用 `followRoute(camera, route, s, x, { height: 3, distance: 7, ahead: 8 })` 追拍，保持镜头焦距。`turn` 从 0 到 1 调整视线对前方弯道的跟随程度。相机应位于场景根下。

## 直接渲染三维路径

`bind(mesh, route)` 将当前窗口绑定到一个普通 `InstancedMesh`。网格容量需覆盖所有移动对象。网格可整体变换，不支持逐实例颜色、变形目标或自定义着色器。与 [NetworkFlow](NETWORK.md) 一样，绑定期间由 Rust 提供对象变换，实例槽位随窗口变化。曲线路径保留坡度、高度和横向偏移，始终上传完整三维矩阵。

绑定后每次 `step` 或 `observe` 返回 48 字节摘要。`stats.poseBytes` 初始为 0，显式访问 `flow.agents` 才会读回当前窗口的完整状态，大小为 40 + 48 × 可见数字节。渲染后可通过 `renderer.info.tide.boundBatches` 和 `boundInstances` 查看场景中所有直接绑定的批次与实例数。构造时仍会读取初始窗口，若要推迟此项开销，可在构造参数中指定 `view: { span: 0 }`，绑定后再调用 `flow.observe()`。

JS 侧的 `instanceMatrix` 在绑定期间不更新。需要在 JS 侧拾取、读取矩阵或同步多个网格时，先调用 `flow.unbind()` 解除绑定并将网格实例数清零，再调用 `flow.sync(carts, route)`。更新时改为每次观察后执行 `sync`。调用 `flow.dispose()` 会自动解除绑定。

参考[赛车](../../examples/solara/README.md)与[分拣仓](../../examples/warehouse/README.md)。需要任意路网的点到点规划时，另见[导航系统](NAVIGATION.md)。
