# GPU 路网移动组件

`GpuNetworkFlow` 将有前后顺序的移动对象沿图上的双向通道推进。适合仓库运输车、园区接驳和路网交通。应用提供普通的 `InstancedMesh`，Rust 计算路径，GPU 执行排队、跟车、路口仲裁和转弯投影。以下仓库示例在已有的 Tide3D 场景和渲染器中运行。

```ts
import * as THREE from '@tide3d/three';
import { RoadNetwork, GpuNetworkFlow } from '@tide3d/engine/kits';

const track = RoadNetwork.grid(3, 1, 20);
const agents = [
  { from: 0, to: 1, goal: 2, progress: 6, speed: 12 },
  { from: 0, to: 1, goal: 2, progress: 10, speed: 8 },
];
const carts = new THREE.InstancedMesh(
  new THREE.BoxGeometry(1.2, 1, 2),
  new THREE.MeshBasicMaterial({ color: 0x39aca7 }),
  agents.length,
);
const line = new GpuNetworkFlow(track, { agents }).bind(carts);
scene.add(carts);

// 每个 1/60 秒固定步执行一次。120 至 239 步关闭第二条边。
function update() {
  const tick = line.stats.tick;
  line.step(tick >= 120 && tick < 240 ? 1 : -1);
}

// 宿主的渲染回调中
function draw() {
  renderer.renderRetained(scene, camera);
}

// 仅在明确需要更新计数时调用，放在 draw() 之后。
async function inspect() {
  const { observedTick, waiting, delivered } = await line.inspectAsync();
  console.log(observedTick, waiting, delivered);
}
```

创建时前车与后车的初始距离正好等于默认间距 4 米。首步后车等待，前车按 8 米/秒行驶。封路会暂时切断通往第三站的路线，恢复后两车继续运行。在关卡结束时调用 `line.dispose()`，停止使用路网后调用 `track.dispose()`，再按普通 three.js 习惯移除网格并释放材质和几何体。

## 如何选择

| 场景 | 接口 |
| --- | --- |
| 自行编写运动逻辑，共享 GPU 常驻状态和实例输出 | [GpuKernel](GPU-KERNEL.md) |
| 独立、匀速回绕的视觉实例 | [GpuFlow](../../docs/gpu-autonomous.zh-CN.md) |
| 固定通道、排队、让行，低频查看全局计数 | `GpuNetworkFlow` |
| 需要逐车读取、物理联动、任意裁剪窗或无 GPU 的玩法测试 | [NetworkFlow](NETWORK.md) |

通道、速度与路口都属于可选组件。其他游戏可在 `GpuKernel` 上直接使用自己的 WGSL，渲染器只接收变换与着色信息。

## 运行语义

- 调用 `bind(mesh)` 后再推进。使用容量覆盖全部对象的单材质不透明网格，不支持每实例颜色、变形目标或自定义材质。保持世界矩阵为单位矩阵。GPU 在渲染时写入输出，JS 中的 `instanceMatrix` 不会同步变化。
- `step(closed, view)` 推进一步，`advance(steps, closed, view)` 推进多步。两次 GPU 提交间可积累至多 120 步。改变封路状态前需先提交上批步骤。没有画面时可用 `renderer.flushSimulation(mesh)`。一次只能封闭一条双向边，`-1` 表示全部开放。已有车辆可以驶出关闭的边。
- `regions` 复用相同拓扑和初始车辆。每区可指定平移、`speedScale` 和唯一的非空字符串 `id`，区域之间没有交通交互。与 [NetworkFlow](NETWORK.md) 一样，`line.step({ region: 'east', edge: 1 })` 按名称封路，交换声明顺序仍作用于同一区域。更换目标会重开原来的边。传数字沿用旧行为，指定第一个区域的边。默认仅一个原点区域。全图支持 1–65,535 个区域、合计最多 100,000 个实例，还受设备计算与存储能力限制。
- 默认提交全部实例。`observe(view)` 只更改观察范围。XZ 轴对齐矩形可选择任意完整区域，包括非连续下标或空集。每区边界为节点范围向外扩展间距与偏移之和。部分裁剪会明确报错。观察窗口可以在提交前改变。未绘制区域仍参与所有模拟步。实例按声明顺序紧凑输出，模拟状态与报告槽位保持不变。
- 每区预留一个 32 位输出偏移。连续前缀和空集只需可见数。切换到其他区域组合或从中切回时，上传包含偏移和前后两份路表的控制包。窗口平移但选中集合不变时，无需更新控制包。
- `line.stats.tick` 是请求的逻辑步，`line.submittedTick` 是已提交至 GPU 的逻辑步，`visible` 是待绘制数量。其余交通计数来自最近观测，时间标记为 `observedTick`。两端均可在提交后调用 `await inspectAsync()`。原生另提供同步 `inspect()`，会等待 GPU。每次读取每区 32 字节，不回传逐车位姿。请求可能晚于下一次推进返回，应按 `observedTick` 使用结果。
- 当需要将路权或碰撞用于同一步游戏决策时，应直接使用独立的 Rust 模拟。此组件的跟车基于同一通道的直接前车。车辆按前车间距限制速度，对下游队尾预留出口空间。路口一次只允许一辆车进入，等待时间最长者优先，同龄按初始顺序。它不包含自由空间避障、换道或轮胎动力学。

## 数值和数据边界

每区有 1–128 个实例，最多 128 个节点和 256 条双向边。内部位置和边长取整到 1/60,000 米，巡航速度在区域缩放后取整到 1/1,000 米每秒。间距至少为一个位置单位，偏移从零到小于间距。每步巡航距离至少一个单位且不超过间距。边长至少为间距的三倍，最多为 1,073,741,823 个位置单位。初始位置需与两端路口及前车保持足够间距。每区的累计计数为无符号 32 位整数，溢出时回绕。

`track.nextLanes(closed)` 从 Rust 一次获得整张下一跳有向边表。`table[source * nodeCount + goal]` 对边 i 正向返回 2i，反向返回 2i+1，同节点或不可达时返回 0xffffffff。仅首次初始化及封路切换时需要准备路表。三维投影和材质运算仍使用浮点数。原有 `NetworkFlow` 使用双精度模拟，长时间积累或恰好在路口边界时可能与定点版产生不同的决策。对照组采用相同的定点单位，独立执行纯 JS 模拟。

## 复核命令

在仓库根目录完成 [SDK 构建](../three/README.md) 后执行以下命令。Node 测试覆盖路由表、数据布局、提交时序和独立 JS 规则，渲染提交使用测试后端。最后两项需可用的 Chrome WebGPU，在实际设备上核验 WGSL 输出。

```sh
node --test packages/engine/gpu-network.test.mjs packages/engine/network.test.mjs
cargo test --locked -p tide3d-world --lib route_preview
cargo test --locked -p tide3d-js --lib network_routes_and_local_observation_in_quickjs
node tools/three/reference/city/kernel-check.mjs
# 需先构建 target/release/tide-js，核对 WebGPU 和原生宿主上的区域换序与空视野
node tools/three/reference/city/kernel-web.mjs --regions
```
