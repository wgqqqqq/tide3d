# Alpha-1 · 从创作到修复

[架构基线 RFC v1](architecture-rfc-v1.zh-CN.md) · [研发计划](engine-plan.zh-CN.md) · [Agent 命令](runner.md#agent-cli--alpha-1) · [模拟协议](simulation-protocol.md) · [游戏 SDK](../packages/engine/README.md)

首项验收使用原创关卡[《灯塔快递》](../examples/alpha-1/main.ts)。角色从栈桥西侧出发，收集三颗日光石，跳起、落地并被东侧挡板拦住。这个任务能同时检验游戏代码、输入、物理状态、HUD、画面和修复效果。现有 three.js 项目继续用于发现通用兼容缺口。

## 从仓库根目录复跑

按[宿主准备说明](runner.md#agent-cli--alpha-1)安装 Node、esbuild、Wasm 工具和浏览器，准备固定的 three.js r188 源码。仅运行可信的本地游戏。第一次运行会调用 Cargo 构建宿主。

```sh
cargo tide play
# 另一个终端
cargo tide verify alpha-1
```

`play` 打印本地 WebGPU 网址。左右方向键移动，空格跳跃，刷新后重新打包应用。`verify alpha-1` 需要 macOS、Metal 和可用的 WebGPU。它把故障版写入独立的 `target/agent/verification-*/`，保留当前工作树和原有存档。成功时 stdout 返回版本化 JSON，`out` 指向截图、诊断、逐帧数据和 `summary.json`。失败时查看 stderr 和该次目录中的最后一份 JSON。验证驱动见 [verify.mjs](../tools/agent/verify.mjs)。

仅验证玩法时，无需申请 GPU 设备。下面的命令默认使用 macOS QuickJS，输入与构建随运行归档。检查中间状态会从起点快进。

```sh
cargo tide simulate --entry examples/alpha-1/main.ts --input examples/alpha-1/replay.json \
  --ticks 180 --seed 42 --headless --json > target/logic.json
id=$(node -p 'require("./target/logic.json").runId')
cargo tide inspect scene --run "$id" --tick 48 --json
cargo tide inspect materials --run "$id" --tick 0 --json
cargo tide screenshot --run "$id" --host web --camera player --tick 48 --json
cargo tide profile --run "$id" --host macos --frames 180 --json
```

## 对齐时发现的差距与工程拆分

| 工作项 | 对齐前已有 | 本轮实现与验证 | 仍有边界 |
| --- | --- | --- | --- |
| A1-01 独立模拟 | Rust `GameLoop`、World、箱体物理及角色控制已有固定步。JS 不能以同一协议提交和查询 | [Simulation](../src/simulation.rs) 接入 World 与 Physics。原生 Rust 直接提交命令，QuickJS 和 Wasm 共用 [v1 适配器](../src/simulation/wire.rs)。验证错误批次回滚、代际校验和 60 Hz 一致性 | 轴对齐箱体平移。传感器按起终点线段近似，逐步回传全部活跃刚体 |
| A1-02 统一创作 | `@tide3d/three` 能表达场景，游戏需要手写循环、输入及同步 | [Game](../packages/engine/index.js) 接受同一批 Three 对象，添加输入、物理及 HUD。`addPickup` 按需挂接拾取行为。测试零步输入、30/120 Hz 分组、父节点运动、越权写入和销毁复用 | 初版 HUD 仅有数字，传感器默认一次性。仅在所提供宿主中初始化模拟 |
| A1-03 观测 | 原有 runner 以示例和固定视图为主 | [CLI](../tools/agent/cli.mjs) 将模拟、检查、截图、采样关联到运行 ID。归档校验脚本、引擎、输入和图片，支持从头重算 | 当前 CLI 的场景、材质检查针对 TS 游戏。纯 Rust 可直接查询模拟快照，统一 CLI 查询适配待补。外部资源和异步事件未入档 |
| A1-04 跨端与修复 | 既有 JS 四端宿主和 `TIDEGPU1` 回放能验证单独的画面 | 同一包由 QuickJS + Metal 和浏览器 JS + Rust/Wasm + WebGPU 执行。比对原始 RGB、事件、位置、诊断与分段性能 | macOS 为离屏渲染，Web 另测真实键盘。移动交互属于 Alpha-2。固定视图仍只作为绘制回归 |
| A1-05 增量同步 | [SceneSync](../packages/three/scene.js) 已缓存几何、纹理和实例批次 | 增加访问节点、提交调用、数组字节与矩阵计时。[渲染桥测试](../tools/three/renderer-test.mjs) 验证相机移动、静止与同帧连续写 | JS 仍按帧访问可见节点，检查材质并比较矩阵。资源代际、换父顺序与 Rust 常驻场景协议未覆盖全链路 |

## 验收条件

- **故障可定位。** 只修改海面 `lagoon` 的 `roughness`，从 0.32 改为 1.4。逻辑运行应在 tick 0 返回 `MAT_RANGE`，给出对象和材质 ID、原始值、范围及修复建议。默认渲染必须拒绝非法值。显式 `--diagnostic` 可临时限幅截图，仍保留错误并退出 2。
- **修复可验证。** 修正源文件，重新打包并取得新的构建和运行 ID。引擎版本、种子及输入相同，两端使用同一个 bundle。修复后默认模式无诊断。回归脚本只验证已知修复，自动修复率需通过另行设计的盲测来评估。
- **玩法可验证。** 初始步不积分。固定[轨迹](../examples/alpha-1/replay.json)在第 20、59、98 步分别触发拾取，第 48 步角色在空中，第 70 步落地，第 139 步首次碰到东侧挡板。第 180 步位置为 `[4.75, 0.5, 0.8]`，误差小于 `1e-5`，三件物品均隐藏，HUD 为 03。
- **图像独立比较。** 比较 640×400 含 HUD 的初始、跳跃、终点与故障预览。此场景的自动断言要求跨端 RGB 平均绝对误差低于 2 个色阶，并检查 HUD 区域和修复画面确有变化。阈值仅用于本例。
- **分开度量。** `profile` 的 180 帧各推进一个模拟步，含首帧开销，逐帧等待完成。CPU 计时包含该步逻辑、JS 场景更新和命令提交。队列时间从同一起点计至完成通知，包含调度和等待。两者不可相加。硬件 GPU 时间、显示帧间隔、内存没有测到时均为 `null`。`logicMs` 覆盖全部模拟步，`matrixMs` 仅覆盖渲染器显式矩阵更新。

## 首次双端记录

Apple M4，macOS QuickJS + Metal 离屏与 Chrome 159.0.8154.113 WebGPU。固定 three.js r188，种子 42，分辨率 640×400，每端串行采样 180 帧。引擎源码摘要前缀 `32de41b90378`，故障包 `b121b052be35`，修复包 `85934d235612`。下表为修复后同一包的单轮数据，单位为毫秒。

| 宿主 | CPU 提交中位数 | CPU P95 | 至队列完成中位数 | 至队列完成 P95 | 180 步逻辑累计 |
| --- | ---: | ---: | ---: | ---: | ---: |
| macOS | 9.11 | 13.05 | 12.19 | 18.96 | 46.65 |
| Web | 1.10 | 2.10 | 4.95 | 9.40 | 24.90 |

两端各有 26 条相同的有序事件，包括 3 次拾取和 23 条碰撞记录。持续向挡板移动会产生多条接触记录。四组图像逐组比较，每组只有 1 像素的 RGB 最大通道差为 1。初始步加 180 次模拟共 181 次提交，双向数组共 44,320 字节。终帧两端都走 Direct，19 次绘制，274 个实例。该帧已停止移动，仍访问 307 个可见遍历节点，向渲染桥提交 1 次、352 字节。几何、纹理与实例写入均为 0 字节。

材质故障由 Agent 有意植入并修正，过程中没有人工修改游戏或操作角色。双端自动验收以确定的故障和修复为输入。Web 另用键盘事件验证角色从起点走至挡板，HUD 从 00 切换为 03。未在 macOS 原生窗口上验证交互。串行等待的时间不代表实时 FPS。CPU 路径的差距值得优先分析，现有计时不足以归因到某一种脚本运行时。

## Alpha-1 结束时的候选任务

当前排期以[研发计划](engine-plan.zh-CN.md)为准。下列查询与工具扩展列入储备，优先推进可玩游戏能力。

1. **先补查询和状态边界。** 对同一只带父节点的角色，用 Rust、QuickJS 和 Wasm 重放同一组移动、瞬移、换父、销毁与重建。对照相同 tick 的实体、资源代际及诊断。给原生 Rust 游戏增加相同的 CLI 报告结构。
2. **用数据决定下沉顺序。** 增加静止、仅移动相机、局部移动和全场更新四组相同几何负载。区分 JS 检查、变换、传输和 GPU 写入开销。先做版本化资源更新和局部脏区，再评估共享内存或第二运行时。
3. **补齐复现条件。** 输入归档加入外部资源摘要和异步完成顺序，验证离线缺失、顺序变化和自动重载。MCP 复用已稳定的 JSON。Alpha-2 使用相同关卡接入手机触控、NPC、任务、存档与声音，单列真机和模拟器。
4. **保留已有专项回归。** GPU Driven、虚拟化几何、万人角色、大世界流送和四端原作兼容继续按原有命令验证。Beta 在相同镜头、分辨率、画质与工作量下比较 Direct 和 GPU Driven。
