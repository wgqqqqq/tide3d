# Alpha-2 第五十三轮 · 最后一车灯油

基线 `f18c3fd`。本轮把异步驻留、分层交通、组合存档和原生矩阵更新接在同一份[关卡代码](../examples/last-oil/main.ts)上。产品目标仍按[研发计划](engine-plan.zh-CN.md)验收。

| 西岸建筑已卸载，油车等待 | 重新开放主桥，守住灯塔 |
| --- | --- |
| ![两桥封闭](rendering-53/macos-reopen-0-2100.png) | ![等待结束，灯塔点亮](rendering-53/macos-reopen.png) |

[操作说明](../examples/last-oil/README.md) · [WebGPU 末帧](rendering-53/web-reopen.png) · [Metal 末帧](rendering-53/macos-reopen.png) · [关卡记录](rendering-53/oil.json)

## 1　交付必须由实际到站触发

《最后一车灯油》复用《风灯港》的美术、道路和步道。3 辆车共用一张六节点路网，97 名行人使用单独步道。守灯人要在三分钟内击退 11 波袭击，在油车实际到达东库后去东岸点灯，并坚持到最后。模拟按 60 Hz 推进。玩家位置、闸门指令、战斗、镜头选择和点灯归应用。路权、运动时钟和队列归 Rust 路网。货物、库存和首次签收归 Rust 订单系统。分区只负责场景对象。

| 固定输入 | 两端首次签收步 | 东库终值 | 结果 |
| --- | ---: | ---: | --- |
| 两桥开放 | 4,855 | 1 | 点亮 |
| 第 2 步关主桥 | 8,508 | 1 | 经北桥绕行后点亮 |
| 两桥全封，第 4,200 步开主桥 | 8,611 | 1 | 停车等待后点亮 |
| 两桥始终关闭 | 无 | 0 | 挡住袭击，灯塔仍熄灭 |
| 未防守 | 无 | 0 | 第 2,699 步失守，世界停止 |

主路线第 2,100 步在东岸看不到西岸油车，仍按 `truck-0` 查得它停在西侧。第 8,000 步视点又回西岸，东侧的车仍在运输。第 9,300 步到东岸再次看见原车，库存为 1。测试还覆盖提前点灯无效、签收后返程不重复结算、从胜利档重开，时钟从 10,800 归零后走到第 59 步，库存和路障复位。

## 2　跨进程存档

[世界 API](../packages/engine/WORLD-SAVE.md)把一组同步构造器纳入已有的 `level.use` 生命周期。存档保留游戏声明的字段和系统自己的快照。每次装配及保存时校验版本、字段、系统集合与业务约束。示例同时检查两个路网的步数和待签收订单的采样时钟。失败时清理已创建的资源。冷启重新推导渲染窗口、排队关系和路径缓存。

```ts
const { state, systems } = level.world('line', {
  version: 1,
  state: { closed: false },
  systems: { motion: saved => new NetworkFlow(roads, { agents }, saved) },
});
level.onTick(() => systems.motion.step(state.closed ? bridge : -1));
```

[回放工具](../tools/three/reference/oil-replay.mjs)在第 2,100、5,700、9,300 步触发游戏自己的保存键。每个进程退出后从文件读回原始 JSON，送入下一进程的隔离槽，再从下一步输入开始执行。分别以 Web 和 macOS 开始，两条链各跨三次进程。两次连续运行和两条交叉恢复链的最终存档均为 **24,891 字节，逐字节相同**。SHA-256 为 `c1f89414f8564e1ec5f4d7fe024d9b89ba809a92e27bf6d11e12762c6fae1e25`。检查点选在松键后，物理设备状态不随档迁移。

另外实测真实存储。Web 生产包使用隔离浏览器目录，用键盘关两座桥、移动和保存，关闭浏览器后新进程使用同源 localStorage 恢复，位置与开关一致，继续模拟再存时行人快照变化，重开后清档。QuickJS 通过 [check-save](../tools/three/native/check-save.mjs) 和本地只读探针记录跟车、右移、保存共 320 步，真实槽位 24,870 字节，第二进程启动时 17 个检查字段一致。[独立工厂用例](../tools/three/native/check-save.test.mjs)另验阻塞与交付后两次进程重启，1,100 步终档与连续运行完全相同。

只保存显式注册的系统与业务字段。渲染器、资源、上一步加速计数、任意 JS 堆和未声明的外部状态均不进档。两个平台没有隐式共享存储或云同步。

## 3　异步流送和实测驻留

[`streamPartition`](../packages/engine/WORLD-PARTITION.md) 复用 Rust 分区差分。限制并发和驻留加在途的总预留，优先近格。已取消而尚未结束的请求继续占槽，迟到结果直接释放。若新旧表示可同时容纳，先完成替换再卸旧。预算不足允许暂时缺格。调低预算后，原有在途预留可能暂时超过新限额。相同格子和细节级别在快速往返后若估价变化，必须重新准入。

- 关卡在本地异步准备建筑簇。并发 2，预算 192 KiB，近格按 64 KiB、远格按 16 KiB 估算。主路线两端预留峰值 160 KiB，装入 29 次、退役 27 次，结束保留 2 格。初次挂载完成即可刷新车辆和跟踪标记，不推进模拟。
- [流送专项](rendering-53/partition-stream.json)在两个宿主各绘制 41 帧，20 次收缩与跨区切换。按实际绘制缓冲大小计费，三格时几何 1,216 B、实例 204 B，单格时 912 B、68 B。分别发起 65 次加载并释放 65 次，含 2 个被取消的迟到结果。退出后几何、实例缓冲和批次数均为零。
- 关卡的声明预算与专项的缓冲统计口径不同。尚未覆盖远程下载、后台并行解码、整机内存和驱动实际显存。

## 4　独立大图与分层模拟

[单图实现](../crates/tide3d-world/src/network/routes.rs)在 512 点以内沿用全点对表。更大的图使用邻接表、连通分量和按目的地缓存的反向路径树，每种路况保留至多 128 棵。等长整数边用 BFS，其他边用 Dijkstra。封路统计按目的地分组，避免 129 个目标交错时反复挤出同一树。输入上限 8,192 点、131,072 条边。实际规模按下表记录。

[`flow.step(closed, view)`](../packages/engine/NETWORK.md) 为窗口外的安全直行段复用至多 8 步决策。位置、到站和路权每步仍更新，窗口变化时重新检查。靠近视野边界时计入大世界坐标的舍入余量。每步仍遍历全部实体，频繁变更目的地仍可能触发重新规划。

[1,000 个具名实体专项](rendering-53/network-scale.json)使用一张 1,024 点、1,984 边的连通图。Node/Wasm 全量决策、分层决策、浏览器 Wasm 和 macOS QuickJS 分层决策在六处的模拟存档摘要完全相同。第 490 步反转声明顺序再恢复，所有 ID 保留。两图形宿主最后各全量观察，1,000 个实例各用一次绘制提交。这里只验证最后一帧，未测千实体持续渲染帧率。

| 步 | 观察范围内 | 安全直行 | 滞留 | 累计到达 |
| ---: | ---: | ---: | ---: | ---: |
| 90 | 60 | 940 | 0 | 0 |
| 210 | 61 | 437 | 0 | 0 |
| 490 | 0 | 36 | 873 | 0 |
| 610 | 0 | 92 | 873 | 0 |
| 900 | 78 | 489 | 0 | 0 |
| 1,800 | 48 | 441 | 0 | 127 |

31 条通路关闭时累计 848 次改道。全部 32 条通路关闭后移走观察窗口，实体继续模拟。重开后追踪对象的 X 从最初的 −76 m 变到 157.47 m。全程路权违规 0 次。

## 5　帧耗与原生更新

Apple M4，640 × 400，Chrome 159 无头 WebGPU、QuickJS 离屏 Metal。均绘制 3D 和 HUD，单帧提交后等待队列完成。主路线每端 10,800 步、10,800 帧，无限速。其他路线和跨进程片段每 30 步绘制一帧，每个固定步和输入都执行。9 组同位置两端读回画面，每组最多 2 个像素相差 1 个色阶。

| 主路线 | CPU P50 / P95（ms） | 到队列完成 P50 / P95（ms） | 超过 16.67 ms | 末帧绘制 / 三角形 |
| --- | ---: | ---: | ---: | ---: |
| Web | 0.30 / 0.70 | 1.80 / 4.20 | 1 | 54 / 15,410 |
| macOS | 1.502 / 1.987 | 3.080 / 5.507 | 1 | 54 / 15,410 |

未测显示、输入到光子延迟或功耗。CPU 包含宿主编码与提交，队列完成时间含 CPU，不单列 GPU。主路线为加速模拟的三分钟，未做三分钟真机持续负载主张。无头回归中还有编译与其他专项并行运行，以下独立配对另行串行测量。

### 矩阵更新对照

场景快照复制私有数组中的值，不将数组交给应用。Rust 只对本地编辑清除本地矩阵戳，继承的变化仅使世界矩阵失效。原生私有世界矩阵可复用镜像判定，读取公开 `elements` 或写入后回退到重新检查。

[串行 A/B/B/A](rendering-53/scene-native.json)用《风灯群岛》巡港各跑 540 帧。A 为 R52 二进制与 R52 的 `identity.js`、`scene-membership.js`，B 为当前二进制与这两个模块。其余 SDK、输入和驱动一致。两轮各取等权平均。四次事件、19 个状态、快照、每帧绘制数和三角形、末帧原始 RGBA 均相同。

| 每组两次 | 矩阵均值（ms） | CPU 均值（ms） | 整帧均值（ms） | 两次整帧 P95（ms） |
| --- | ---: | ---: | ---: | ---: |
| A | 1.269 | 9.297 | 13.392 | 17.70 / 18.29 |
| B | 0.725 | 8.974 | 13.339 | 18.60 / 17.16 |

末帧 1,457 个节点、21 项本地编辑、648 个世界变换更新。实际扫描从 1,457 降到 767 个节点，标量核对从 35,536 降到 14,432 次。矩阵阶段均值下降约 43%，整帧变化小于两次运行间波动。不能据此宣称稳定帧率提高。

### 60 Hz 限速回归

| 回放 | 步数 | Web / Metal 完成帧每秒 | Web / Metal 整帧 P95（ms） |
| --- | ---: | ---: | ---: |
| [风灯港](rendering-53/harbor.json) | 1,800 | 59.99 / 59.96 | 11.50 / 12.07 |
| [风灯群岛 · 巡港](rendering-53/guard.json) | 540 | 59.59 / 58.59 | 11.90 / 19.12 |

[八张截图](rendering-53/frames.json)和 R52 同端 PNG 逐字节一致。风灯群岛跨端依然有 HUD 字形差异，巡港末帧 RGB 平均绝对差 1.70，峰值 239。Metal 巡港 P95 超过单帧预算。

## 6　复核

Rust 工作区库测试通过 427 项，另跑默认忽略的 15 项全部通过。严格 JS 测试通过 736 项，跳过依赖外部检出的求是之城、OX Alpha 和 Hillclimb 三项。44 个 TS 入口、生产包模块边界、格式、三库 Clippy 与 `cargo tide verify alpha-1` 均通过。最小 Game 未引入流送或路网。单独导入 `streamPartition` 只打入分区、流送和资源三个引擎模块。

[宿主准备](runner.md)后在 macOS 运行以下命令。测量时本地按 `engineId` 与产物摘要复用 release 二进制和 Wasm。回归记录中的 `rev` 为测量时的父提交。构建发行包未打开游戏窗口，两份生产 `game.js` 相同，SHA-256 为 `b7294dbdb69601cb1f92a187328e95dde5d1809d5d0b4b85ebff3b15d738b440`。

```sh
node tools/three/build.mjs
node tools/three/sdk-usage.mjs
cargo test --locked --workspace --lib
cargo test --locked -p tide3d -p tide3d-js -p tide3d-three --lib -- --ignored --test-threads=1
cargo clippy --locked -p tide3d-world -p tide3d-three -p tide3d-js --lib -- -D warnings
cargo fmt --all -- --check
cargo tide verify alpha-1
TIDE_DETAIL_GPU=1 TIDE_ATMOSPHERE_GPU=1 TIDE_SCATTER_GPU=1 TIDE_PREFAB_GPU=1 TIDE_OVERLAY_GPU=1 \
  node --unhandled-rejections=strict --test --test-concurrency=2 $(git ls-files '*.test.mjs') packages/engine/test.mjs
node tools/three/reference/partition-stream.mjs
node tools/three/reference/network-scale.mjs
node tools/three/reference/oil-replay.mjs
node tools/three/reference/beacon-replay.mjs target/r53/guard guard
TIDE_PREWARM=1 node tools/three/reference/harbor-replay.mjs target/r53/harbor
cargo tide build examples/last-oil/main.ts --platform web
cargo tide build examples/last-oil/main.ts --platform macos
```

原生 A/B 需保留两个版本的 release 宿主。在基线和当前检出分别运行 `cargo build --locked --release -p tide3d-js --bin tide-agent --target-dir <独立输出目录>`，再在当前检出执行以下命令。

```sh
node tools/three/reference/scene-native-pairs.mjs "$R52/release/tide-agent" "$R53/release/tide-agent"
```
