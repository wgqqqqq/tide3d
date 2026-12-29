# 固定步模拟协议 v2

依据 [RFC v1 第 4 节](architecture-rfc-v1.zh-CN.md#4-谁写状态什么时候可读)。协议只处理场景内已经挂接的箱体、斜坡与胶囊角色、控制输入和事件。几何、材质、父子关系和渲染提交继续由场景桥管理。固定视图 `TIDEGPU1` 只用于绘制回放。

物理提交、角色状态和空间查询统一使用 v2。旧物理包、创建操作码 3 和一次性传感器事件 2 已移除。升级 SDK 时请同时重建 Wasm 和原生宿主。本文后半部分的其他模拟批次独立编号。

## 入口与状态

- Rust 游戏直接调用 [`Simulation::step(tick, &[Command])`](../src/simulation.rs)，得到带类型的 `Snapshot`。独立的 `World` 持有位置、碰撞体及速度，`Physics` 负责积分和接触求解。无需加载 JS、创建窗口或申请 GPU。
- SDK 通过 `globalThis.__tideHost.createSimulation()` 得到实例。QuickJS 的 `__native.createSimulation()` 和 Wasm 的 `new Simulation()` 都调用 [同一个 Rust 编解码器](../src/simulation/wire.rs)。每个实例只接收本游戏的句柄。开发者使用 `Game` 和 `game.physics.attach`，无需手动组包。
- 宿主提交一个 `Float32Array`，同步取回一个独立的 `Float32Array`。每个 tick 一批有序增量，返回全量刚体快照和本步事件。初始 `tick = 0` 只应用命令，不积分或发事件。随后连续递增，每步 1/60 秒。没有输入时仍提交 `[2, tick]`。渲染可以跨越零到多个步。
- 挂接时采集世界中心和全长，后续 Rust 独占模拟位置。SDK 在父对象恢复后将世界中心换算成本地坐标，避免父节点二次位移。后续视觉旋转、缩放不会改变碰撞体。改变尺寸需移除并重建。

## 输入

头部为 `[2, tick]`，其后每条命令恰好九项 `[op, slot, generation, x, y, z, sizeX, sizeY, sizeZ]`。未用字段填零。单位采用世界长度和秒。向量需有限，提交的中心、尺寸、速度和重力分量绝对值上限为 10¹²。尺寸的一半必须严格为正。

| op | Rust 命令 | 语义 |
| --- | --- | --- |
| 1 | Attach · Static | 创建固定箱体，XYZ 中心，size 为 X、Y、Z 三轴全长 |
| 2 | Attach · Dynamic | 创建单位质量、零初速度、无反弹的动态箱体 |
| 3 | 已移除 | 返回 `TIDE_INVALID_COMMAND`。创建传感器用 op 9 |
| 4 | Move | 设置动态体或角色的水平速度 X、Z，保留原 Y 速度。持续到后续命令或碰撞改变速度 |
| 5 | Impulse | 叠加动态体或角色的 XYZ 冲量 |
| 6 | Teleport | 任意活跃物体移动到指定世界中心，速度清零。瞬移路径不参与传感器检测或运载 |
| 7 | Remove | 移除物体，立即令当前句柄失效 |
| 8 | Gravity | 仅 tick 0 可设置竖直加速度。slot、generation 为 0，Y 非正。未提交时为 0。地板需显式挂接 |
| 9 | Attach · Sensor | 创建非阻挡、可重复触发的箱形传感器。中心和全长与 op 1 相同 |
| 10–13 | Attach · Ramp | 依次沿 +X、−X、+Z、−Z 上升的实心静态斜坡。包围盒中心及全长与 op 1 相同，每轴至少 10⁻⁶ |
| 14 | Attach · Character | 创建 Y 轴直立的胶囊角色，位置为中心，尺寸是 `[直径, 含两端的全高, 直径]`。全高 ≥ 直径 ≥ 0.001 |
| 15 | Attach · Kinematic | 创建可平移的实心箱体，中心和全长同 op 1 |
| 16 | MoveTo | 指定运动学箱体本步结束时的世界中心，后三项填零。最后一个目标生效 |
| 17 | QueryShape | X 为查询层索引 0–31，Y 为世界 Y 轴旋转弧度，绝对值最大 10¹²。默认层为 0。只有盒体允许非零旋转。其余字段填零 |
| 18 | Collision | X 为物理层索引 0–31。Y、Z 为对方层掩码的低、高 16 位，各用一个整数。sizeX 为绕世界 Y 轴弧度，绝对值最大 10¹²。仅静态或可平移箱体能设非零角度。默认层为 0，允许所有层，朝向 0 |
| 19 | Surface | XYZ 为质量、摩擦系数、恢复系数。质量范围 10⁻⁶ 至 10¹²，默认 1。只有动态箱体可改变质量。两种系数均在 [0,1] 内，默认 0，限动态、静态和可平移箱体 |

新增命令需要支持它们的宿主。op 17–19 可在创建行之后同批提交，也可由 Rust 后续更新。同一代句柄按指令顺序应用，复用槽位恢复默认值。设置表面参数不会重设速度。冲量按该指令执行时有效的质量换算，Δv = J / m。

op 18 设定实体接触。双方掩码都包含对方所在的层才执行碰撞、角色支撑和传感器检测。已在区域内的物体失去过滤资格时会收到一次退出事件。只读查询继续由 op 17 控制。未显式设置查询朝向时，查询跟随实体偏航角，之后的视觉旋转不自动同步。op 19 配置表面，摩擦和恢复系数都按两端最大值合并。坡面和角色仍用支撑模型。见 [SDK 物理接口](../packages/engine/PHYSICS.md)。

`tick`、`slot`、`generation` 最大值均为 16,777,215。物体槽位为正整数，首次使用的代际为 1。SDK 分配槽位，删除后重用必须恰好加一。代际耗尽需换槽位，tick 耗尽需新建模拟。先验证整批命令，再将每个槽位的最终状态写入 ECS。重复写以顺序为准，删除、重建后的旧句柄断言在同一批次中仍然生效。

## 只读空间查询

`raycast`、`sweepSphere` 和 `overlapSphere` 共用最近一次提交的 Rust 状态，不推进 tick。SDK 的 `exclude` 和待移除句柄一起编码为排除对。所有方法都接收零个或多个正整数 `slot, generation` 对，`includeSensors` 仅接受 0 或 1。三种查询都必须将掩码拆为低、高两个 0–65535 整数，避免经过浮点传输时丢失低位。SDK 默认查询全部层，编码为 `65535, 65535`。层索引与掩码匹配、传感器开关和句柄排除共同生效。

| 方法 | v2 输入，表内每行末尾均可追加排除对 | v2 输出 |
| --- | --- | --- |
| raycast | `[2, ox, oy, oz, dx, dy, dz, range, includeSensors, low16, high16]` | 未命中为 `[2]`，命中时追加 `slot, generation, distance, px, py, pz, nx, ny, nz` |
| sweepSphere | `[2, ox, oy, oz, dx, dy, dz, range, includeSensors, radius, low16, high16]` | 同射线 |
| overlapSphere | `[2, cx, cy, cz, radius, includeSensors, low16, high16]` | `[2, ...命中句柄对]`，按句柄升序，未命中为 `[2]` |

示例 `[2, 0, 1, 0, 4, 1, 1, 32768]` 在 (0, 1, 0) 查询半径 4 的球，包含第 0 层和第 31 层的实体和传感器。半径须为正，最大值为 10¹²。使用约定和用例见[物理接口](../packages/engine/PHYSICS.md#rust-与协议)。

## 输出

头部为 `[2, tick, bodyCount, eventCount]`，紧跟按槽位升序排列的 `bodyCount` 条九项状态和按类型、句柄排序的 `eventCount` 条五项事件。

- 状态为 `[slot, generation, kind, x, y, z, vx, vy, vz]`。kind 与创建命令编号相同。位置和速度为本步结束后的世界值。角色速度是自身控制和重力积分后的速度，不包含触地贴坡与平台运载产生的额外位移。平台速度按本步目标位移乘 60 计算，没有目标或 tick 0 为零。
- 事件为 `[type, actorSlot, actorGeneration, otherSlot, otherGeneration]`。type 1 是现有物理系统的碰撞冲击，法向相对速度至少为 0.5，同一步相同事件去重。持续施压可在后续步再次触发。静止接触、低速阻挡不保证产生冲击事件。
- type 3 和 4 分别是动态体或角色进入和离开传感器。每对运动对象和传感器独立计数，停留期间不重复触发。动态箱体用步首至碰撞求解后步末的线段对扩张箱体测试，包含边界。胶囊角色使用实际形状扫掠。单步穿越区域时先发进入，再发离开。瞬移从落点开始测试，落到区域外会结束此前的重叠。移除任一方时直接清除配对，不向失效句柄发送离开事件。

例如，无重力下从原点出发，第一步抵达 X = 1 并进入传感器。

```js
const world = globalThis.__tideHost.createSimulation();
world.submit(new Float32Array([
  2, 0,
  2, 1, 1, 0,   0, 0, 1, 1, 1,
  9, 2, 1, 1.5, 0, 0, 1, 1, 1,
]));
const view = world.submit(new Float32Array([2, 1, 4, 1, 1, 60, 0, 0, 0, 0, 0]));
// view[7] === 1，末尾事件为 [3, 1, 1, 2, 1]
```

## 胶囊角色和运动学平台

`Simulation::character_states()` 返回最近一次完成步的 `Vec<CharacterState>`，每项含 `handle` 与 `support: Option<Handle>`。QuickJS 与 Wasm 通过无参数的 `characterStates()` 获取一份独立的 `Float32Array`。按角色槽位升序，头部为 `[2, tick, count]`，每行五项 `[slot, generation, grounded, supportSlot, supportGeneration]`。接地时 grounded 为 1，后两项指向完整支撑句柄。空中三项均为 0。查询不推进模拟，初始步也能读支撑，提交失败后保持上一份结果。

- op 4 和 op 5 保持原本的有序输入。角色跳跃由 SDK 在上一步接地时提交一次向上冲量。直接调用冲量没有跳跃权限检查。角色被向上发射的当步立即脱离平台，空中不继承平台速度。
- op 16 的目标在本步求解前生效。若上一步的支撑仍为同代运动学箱体且角色没有起跳，Rust 先将平台平移量用于一次受障碍物约束的角色扫掠，再求角色自身移动。op 6 瞬移清除之前的目标或角色支撑。移除后复用槽位不会继承乘客。
- 射线与区域检测按胶囊实际形状判定。非阻挡区域先按包围盒排除远处对象，再以胶囊扫掠检查本步首尾中心之间的线段。角色与箱体共享同一套事件类型和回调。
- 见[选型、实测及复跑](rapier-evaluation.zh-CN.md)。仅新增的角色求解使用 Rapier，已有动态箱体和纯 Rust 点角色保持原有行为。

## 触发区和门

SDK 的 `sensor` 会持续检测进出，回调参数是进入或离开的动态体或角色 `Body`。下例让第一个进入开关区域的角色打开一道门。`door` 和 `pad` 都是已加入场景的箱体网格。

```ts
const blocker = game.physics.attach(door, { type: 'static' });
game.physics.attach(pad, {
  type: 'sensor',
  onEnter() {
    if (!door.visible) return;
    door.visible = false;
    blocker.destroy();
  },
});
```

SDK 在同步完本步物理结果后按事件顺序调用回调，`game.events` 中对应的类型为 `sensorEnter` 和 `sensorExit`。回调内的删除即时使 SDK 句柄失效，物理变更在下一次提交生效。同批后续事件若涉及已移除的句柄，将跳过分发，复用同一网格或槽位也不会收到旧事件。

一次性拾取由 SDK 的 [`addPickup(game 或 level, object, options)`](../packages/engine/PHYSICS.md#传感器和一次性拾取) 组合实现。它在第一次进入时销毁传感器、隐藏物体并回调 `onCollect(item, actor)`。Rust 物理层不管理网格显隐、奖励或存档。

## 失败与回归

校验失败时保持上一快照、代际和 tick，可修正后整批重试。Rust 返回 `Error { code, tick, handle, help }`，宿主抛出以错误码开头的异常，附带 tick、可提取的槽位和代际、修复提示。

| 错误码 | 检查项 |
| --- | --- |
| `TIDE_VERSION` / `TIDE_INVALID_BATCH` | 版本、头部、命令步长 |
| `TIDE_INVALID_TICK` | 从 0 起逐步递增，避免重复消费 |
| `TIDE_INVALID_HANDLE` / `TIDE_STALE_HANDLE` | 整数范围、活跃对象、代际和重用顺序 |
| `TIDE_INVALID_COMMAND` / `TIDE_INVALID_VALUE` | 操作码、保留字段、尺寸和数值范围 |
| `TIDE_NOT_DYNAMIC` / `TIDE_INVALID_GRAVITY` | 移动与施力权限、重力生效步与方向 |
| `TIDE_INVALID_COLLISION` / `TIDE_INVALID_SURFACE` | 检查物理层、偏航角和允许使用表面系数的刚体类型。op 18 的层及掩码编码错误用 `TIDE_INVALID_COMMAND` |
| `TIDE_INVALID_QUERY_SHAPE` | 查询层或角度不合法。op 17 的层字段编码错误按 `TIDE_INVALID_COMMAND` 拒绝 |
| `TIDE_INVALID_RAY` / `TIDE_INVALID_OVERLAP` | 检查只读查询版本、中心与方向、半径、范围、传感器开关、掩码与排除对 |
| `TIDE_NOT_KINEMATIC` / `TIDE_CHARACTER_DISABLED` | op 16 要求运动学箱体。精简构建使用 op 14 时需启用 `character` 特性 |

```sh
cargo test -p tide3d --lib simulation::
cargo test -p tide3d --doc simulation
cargo test -p tide3d-js --lib simulation::
cargo check -p tide3d-three --target wasm32-unknown-unknown
node tools/three/build.mjs
node --test packages/engine/trigger.test.mjs packages/engine/physics.test.mjs
```

这些命令验证纯逻辑、QuickJS 绑定和实际 Rust/Wasm 传感器回调及空间查询。实际 Web 回放、画面和队列时延需分别运行宿主测试。Web 的 `Backend.completion()` 等待渲染队列完成及回调送达，计时包括宿主调度延迟。

## 独立环线交通批次 v1

[MirroredCircuit](../packages/engine/traffic.js) 是独立的模拟句柄，和通用物理世界共享宿主入口。通过 `Simulation.createTraffic(options, saved)` 建立常驻 Rust 状态。`options` 为 `Float64Array`，依次为版本 1、个数、原点 XYZ、缩放、每行环线对数。`saved` 为空 `Uint32Array` 或 `snapshot()` 的结果。快照只存进度和累计统计，布局由调用方保留，读档时应复用布局和步长。

`observe()` 返回当前步，`step(closed)` 推进一次 1/60 秒并返回新状态。每次只交付一个连续数组。头部为 12 个小端 u32，依次为版本、个数、模拟步低高位、累计交付低高位、累计改道低高位、本步交付、移动数、受前船约束数、位置校验值。使用 `Uint32Array` 视图读取这些位，不对头部做浮点数值转换。后面是每个对象 16 个列主序 f32，总大小为 `48 + 64 × count` 字节。JS 层只保留本步的矩阵视图。纯 Rust 调用者可单独推进而跳过矩阵生成。

`snapshot()` 复用相同的统计头，随后每个对象一个 u32，保存环线毫米进度和分支位。加载会校验长度、版本、状态值、车距和环线顺序。调用侧须将累计交付游标与经济账本一同写入。位置校验仅用于发现误写与跨端差异。

## 独立生产线批次 v2

同一宿主工厂提供 [createSettlement](../packages/three/src/settlement.rs)，输入工人数、种子、配方 JSON 和可选存档字符串。纯 Rust 使用 [Settlement::from_recipe](../crates/tide3d-world/src/settlement.rs) 或 restore。工人和生产线共用一次固定步。挂在关卡上的 [addSettlement](../packages/engine/SETTLEMENT.md) 已托管步进与存档。

宿主句柄的 `step(closure, hire)` 每步只传封路指令和雇佣请求。-1 延续，0 解除，正数含本步。先按步初需求派工，再接受雇佣、到货、生产与发运。所以新开通路线最早下一步获得派工。每步返回 33 个 f64，共 264 字节。下标 0 为版本号 2，1 至 16 为经济报表，17 至 28 为工人汇总，29 至 32 为剩余封闭时间、在途进度、总时长、是否绕行。两表开头的步号必须相同。SDK 解码为[命名字段](../packages/engine/settlement.js)。`game.snapshot().settlements` 可读当步报表。每条生产线各一个句柄。

快照 v2 在同一份关卡档中保存运输进度、配方、收支、职业和体力、搭档关系、封闭期以及尚未提交的命令。恢复时先建立临时句柄，校验配方、人数、种子、库存和收支守恒及两个时钟，再替换现有句柄。展示分区和实例矩阵由游戏重建，不能反写库存。存档量随人口增长。

## 当前边界

实体包括轴对齐动态箱体、支持固定偏航角的静态或可平移箱体、静态楔体及直立胶囊角色。单步内发生滑动或连续碰撞时，传感器检测路径的线段近似可能与实际折线路径不同。当前传感器测试量与动态体和角色总数乘传感器数量成正比，回传数据量随活跃物体数量增长。尚未覆盖旋转平台、角速度、角色互推、资源版本协议、快照恢复或共享内存。仅凭该模拟协议不能推断完整游戏帧率或跨端画面一致性。
