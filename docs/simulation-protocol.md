# 固定步模拟协议 v1

依据 [RFC v1 第 4 节](architecture-rfc-v1.zh-CN.md#4-谁写状态什么时候可读)。协议只处理场景内已经挂接的箱体与斜坡、控制输入和事件。几何、材质、父子关系和渲染提交继续由场景桥管理。固定视图 `TIDEGPU1` 只用于绘制回放。

## 入口与状态

- Rust 游戏直接调用 [`Simulation::step(tick, &[Command])`](../src/simulation.rs)，得到带类型的 `Snapshot`。独立的 `World` 持有位置、碰撞体及速度，`Physics` 负责积分和接触求解。无需加载 JS、创建窗口或申请 GPU。
- SDK 通过 `globalThis.__tideHost.createSimulation()` 得到实例。QuickJS 的 `__native.createSimulation()` 和 Wasm 的 `new Simulation()` 都调用 [同一个 Rust 编解码器](../src/simulation/wire.rs)。每个实例只接收本游戏的句柄。开发者使用 `Game` 和 `game.physics.attach`，无需手动组包。
- 宿主提交一个 `Float32Array`，同步取回一个独立的 `Float32Array`。每个 tick 一批有序增量，返回全量刚体快照和本步事件。初始 `tick = 0` 只应用命令，不积分或发事件。随后连续递增，每步 1/60 秒。没有输入时仍提交 `[1, tick]`。渲染可以跨越零到多个步。
- 挂接时采集世界中心和全长，后续 Rust 独占模拟位置。SDK 在父对象恢复后将世界中心换算成本地坐标，避免父节点二次位移。后续视觉旋转、缩放不会改变碰撞体。改变尺寸需移除并重建。

## 输入

头部为 `[1, tick]`，其后每条命令恰好九项 `[op, slot, generation, x, y, z, sizeX, sizeY, sizeZ]`。未用字段填零。单位采用世界长度和秒。向量需有限，提交的中心、尺寸、速度和重力分量绝对值上限为 10¹²。尺寸的一半必须严格为正。

| op | Rust 命令 | 语义 |
| --- | --- | --- |
| 1 | Attach · Static | 创建固定箱体，XYZ 中心，size 为 X、Y、Z 三轴全长 |
| 2 | Attach · Dynamic | 创建单位质量、零初速度、无反弹的动态箱体 |
| 3 | Attach · Sensor | 创建非阻挡的箱形传感器 |
| 4 | Move | 设置动态体水平速度 X、Z，保留原 Y 速度。持续到后续命令或碰撞改变速度 |
| 5 | Impulse | 叠加动态体 XYZ 冲量 |
| 6 | Teleport | 任意活跃箱体移动到指定世界中心，速度清零。瞬移路径不触发拾取 |
| 7 | Remove | 移除箱体，立即令当前句柄失效 |
| 8 | Gravity | 仅 tick 0 可设置竖直加速度。slot、generation 为 0，Y 非正。未提交时为 0。地板需显式挂接 |
| 9 | Attach · Trigger | 创建非阻挡、可重复触发的箱形区域。中心和全长与 op 1 相同 |
| 10–13 | Attach · Ramp | 依次沿 +X、−X、+Z、−Z 上升的实心静态斜坡。包围盒中心及全长与 op 1 相同，每轴至少 10⁻⁶ |

新增斜坡命令需要支持它们的宿主。`raycast` 另用只读查询包，读取最近一次已提交的姿态，不推进 tick。输入、过滤、有效期及返回格式见[物理接口](../packages/engine/PHYSICS.md#rust-与协议)。

`tick`、`slot`、`generation` 最大值均为 16,777,215。箱体槽位为正整数，首次使用的代际为 1。SDK 分配槽位，删除后重用必须恰好加一。代际耗尽需换槽位，tick 耗尽需新建模拟。先验证整批命令，再将每个槽位的最终状态写入 ECS。重复写以顺序为准，删除、重建后的旧句柄断言在同一批次中仍然生效。

## 输出

头部为 `[1, tick, bodyCount, eventCount]`，紧跟按槽位升序排列的 `bodyCount` 条九项状态和按类型、句柄排序的 `eventCount` 条五项事件。

- 状态为 `[slot, generation, kind, x, y, z, vx, vy, vz]`。kind 与创建命令编号相同。位置和速度为本步结束后的世界值。
- 事件为 `[type, actorSlot, actorGeneration, otherSlot, otherGeneration]`。type 1 是现有物理系统的碰撞冲击，法向相对速度至少为 0.5，同一步相同事件去重。持续施压可在后续步再次触发。静止接触、低速阻挡不保证产生冲击事件。
- type 2 是动态体进入传感器。持续重叠只发一次，离开后再次进入可以重新触发。高速通过采用步首至碰撞求解后步末的线段对扩张箱体测试，包含边界。瞬移时从落点开始测试。拾取策略属于游戏逻辑，消费后需在下一批提交移除。
- type 3 和 4 分别是动态体进入和离开持续触发区。使用与 type 2 相同的检测和边界规则，每对动态体和区域独立计数。停留期间不重复触发。单步穿越区域时先发进入，再发离开。瞬移落到区域外会结束此前的重叠。移除任一方时直接清除配对，不向已失效句柄发送离开事件。op 9 是 Alpha-2 添加的可选命令，旧版 v1 宿主不识别它，原有 op 1 到 8 不受影响。

例如，无重力下从原点出发，第一步抵达 X = 1 并进入传感器。

```js
const world = globalThis.__tideHost.createSimulation();
world.submit(new Float32Array([
  1, 0,
  2, 1, 1, 0,   0, 0, 1, 1, 1,
  3, 2, 1, 1.5, 0, 0, 1, 1, 1,
]));
const view = world.submit(new Float32Array([1, 1, 4, 1, 1, 60, 0, 0, 0, 0, 0]));
// view[7] === 1，末尾事件为 [2, 1, 1, 2, 1]
```

## 触发区和门

SDK 的 `sensor` 仍用于一次性拾取。持续区域用 `trigger`，回调参数是进入或离开的动态 `Body`。下例让第一个进入开关区域的角色打开一道门。`door` 和 `pad` 都是已加入场景的箱体网格。

```ts
const blocker = game.physics.attach(door, { type: 'static' });
game.physics.attach(pad, {
  type: 'trigger',
  onEnter() {
    if (!door.visible) return;
    door.visible = false;
    blocker.destroy();
  },
});
```

SDK 在同步完本步物理结果后按事件顺序调用回调，`game.events` 中对应的类型为 `triggerEnter` 和 `triggerExit`。回调内的删除即时使 SDK 句柄失效，物理变更在下一次提交生效。同批后续事件若涉及已移除的句柄，将跳过分发，复用同一网格或槽位也不会收到旧事件。

## 失败与回归

校验失败时保持上一快照、代际和 tick，可修正后整批重试。Rust 返回 `Error { code, tick, handle, help }`，宿主抛出以错误码开头的异常，附带 tick、可提取的槽位和代际、修复提示。

| 错误码 | 检查项 |
| --- | --- |
| `TIDE_VERSION` / `TIDE_INVALID_BATCH` | 版本、头部、命令步长 |
| `TIDE_INVALID_TICK` | 从 0 起逐步递增，避免重复消费 |
| `TIDE_INVALID_HANDLE` / `TIDE_STALE_HANDLE` | 整数范围、活跃对象、代际和重用顺序 |
| `TIDE_INVALID_COMMAND` / `TIDE_INVALID_VALUE` | 操作码、保留字段、尺寸和数值范围 |
| `TIDE_NOT_DYNAMIC` / `TIDE_INVALID_GRAVITY` | 移动与施力权限、重力生效步与方向 |

```sh
cargo test -p tide3d --lib simulation::
cargo test -p tide3d --doc simulation
cargo test -p tide3d-js --lib simulation::
cargo check -p tide3d-three --target wasm32-unknown-unknown
node tools/three/build.mjs
node --test packages/engine/trigger.test.mjs
```

这些命令验证纯逻辑、QuickJS 绑定和实际 Rust/Wasm 触发区回调。实际 Web 回放、画面和队列时延需分别运行宿主测试。Web 的 `Backend.completion()` 等待渲染队列完成及回调送达，计时包括宿主调度延迟。

## 当前边界

只支持轴对齐箱体平移。单步内发生滑动或连续碰撞时，拾取路径的线段近似可能与实际折线路径不同。当前传感器测试量与动态体数量乘传感器数量成正比，回传数据量随活跃箱体数量增长。尚未覆盖运动学平台、角速度、通用物理后端、资源版本协议、快照恢复或共享内存。仅凭该模拟协议不能推断完整游戏帧率或跨端画面一致性。
