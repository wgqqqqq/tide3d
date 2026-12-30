# Alpha-2 第五十四轮 · 千实体持续渲染与原生场景执行

基线 `5e876f9`。[研发计划](engine-plan.zh-CN.md) · [玩法与操作](../examples/last-oil/README.md) · [游戏入口](../examples/last-oil/main.ts) · [无头回放](rendering-54/oil.json)

| WebGPU | macOS QuickJS + Metal |
| --- | --- |
| ![WebGPU 守住灯塔](rendering-54/web-reopen.png) | ![Metal 守住灯塔](rendering-54/macos-reopen.png) |

## 一份游戏代码，两种独立的工作量

[集市](../examples/last-oil/district.ts)新增 1,000 名有持久身份的搬运工，共用一张 40 节点的连通路网。视点决定近场完整决策区域，远处安全直行段可以降低决策频率。整座集市始终提交 1,000 个实例。原有 97 名栈桥行人和 3 辆车继续独立模拟、按区域显示。因而 1,100 是三个系统合计模拟的人车数。相机裁剪、遮挡和子像素覆盖会减少实际可见人数。未测逐像素可见数，也没有把所有人放入同一个避碰系统。

```ts
// 绑定一次。常规颜色、几何和材质继续用 three.js 对象描述。
flow.bind(mesh);
level.onTick(() => flow.step(-1, nearView, null));
```

`null` 表示绘制全部，省略第三个参数则沿用模拟关注区。业务只在检查点调用 `flow.get(id)`，单次命中读回 88 B。绑定后每步摘要 72 B，双窗口参数共 64 B。JS 不再每步读回并重新提交 1,000 个矩阵。主动读取全量 `agents` 或保存完整世界仍有实际开销。绑定期间实例缓冲、数量与裁剪由源管理，调用 `unbind()` 后可切换回 `sync(mesh)`。

## 实际游戏与原生耗时

Apple M4，arm64，Darwin 27.2.0，Chrome 159.0.8154.113 WebGPU 和原生 QuickJS + Metal。相同 640 × 400 离屏目标、阴影、种子 42、初始视点和无输入。每帧推进一个 1/60 秒固定步，最多一帧在途。CPU 计到提交，完成时间包括 CPU 和等待。没有独立 GPU 时间戳、屏幕呈现、功耗或真机计数。对照使用同一版引擎，[只替换两个 SDK 选项](../tools/three/reference/oil-profile.mjs)。R53 游戏只有原有百人车，不能直接当作等负载对照。

| 路径 | 绘制次数 | 每帧矩阵回传 JS | Metal 渲染桥 P50 | 全场 GPU 实例写入 P50 |
| --- | ---: | ---: | ---: | ---: |
| 显式同步 | 55 | 64,000 B | 72,112 B | 75,480 B |
| 原生绑定 | 55 | 0 B | 8,112 B | 11,648 B |
| 绑定和静态固色合批 | 37 | 0 B | 8,111 B | 11,648 B |

位姿列只计新增人群。桥接列统计全部渲染数组，不计模拟摘要与单实体检查。GPU 列为实例载荷，未计其他缓冲和纹理。数据取[正序 240 帧](rendering-54/profile.json)。同一原生关卡 GPU 实例总载荷由 18,126,824 B 降到 2,825,836 B，减少 84.4%。

### 两种采样给出的结论不同

1. [连续 600 帧](rendering-54/unpaced.json)不等刷新周期，关闭细分计时。Metal 同步 → 绑定 → 再合批的 CPU P50 为 1.401 → 1.415 → 1.227 ms，完成 P50 为 3.023 → 3.035 → 2.750 ms。相对同步，最终完成中位数低 9.0%，但 P95 从 4.123 升至 4.475 ms。Web 的完成 P50 为 3.0 → 2.3 → 2.1 ms。
2. 以 60 Hz 请求绘制，打开分段计时。每端、每种模式各 240 帧，另跑一轮[逆序](rendering-54/reverse.json)，下表各列为两轮对应统计量的等权平均。完成 FPS 为请求节奏下的实测值，不能外推性能上限。首帧和最后一步的检查均包含在内。

| 宿主与路径 | 完成 FPS | CPU P50 | 分类 P50 | 同步 P50 | 完成 P50 / P95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Metal 显式同步 | 59.92 | 3.46 | 0.93 | 0.80 | 7.16 / 10.85 |
| Metal 绑定 | 59.92 | 3.72 | 1.04 | 0.82 | 7.42 / 10.53 |
| Metal 绑定和合批 | 60.03 | 3.92 | 1.00 | 0.77 | 7.70 / 10.40 |
| Web 显式同步 | 59.12 | 1.60 | 0.20 | 0.30 | 6.40 / 9.45 |
| Web 绑定 | 56.61 | 1.95 | 0.25 | 0.30 | 7.70 / 10.00 |
| Web 绑定和合批 | 59.21 | 1.60 | 0.20 | 0.30 | 6.63 / 9.65 |

**原生端仍有 CPU 差距**。表中时间单位为 ms。最终路径的分类和同步在 QuickJS 回调内分别比 Web 多约 0.80、0.47 ms。游戏逻辑分别约 0.40、0.30 ms。Metal 的回调中位数约 3.68 ms，已接近整段 CPU 的 3.92 ms。原生端在回调后仍需执行 Rust 编码，Web 的后端调用边界不同。不能对齐为独立的 GPU 执行时间，也不能把各阶段分位数直接相加。下一步优先减少稳定绘制对象每帧的材料分类、几何检查及提交准备，并保留材质变更、销毁和视图切换的失效测试。限帧下 CPU 反升约 13%，现有证据不足以把它归因于某个 CPU 核心、频率或 GPU。

[静态合批](../packages/engine/HLOD.md)只在显式选择时快照兼容的纯色网格，Rust 编译一次变换和颜色。每帧访问节点中位数从 100 降至 81。单独绑定前后末帧 RGB 完全一致。合批改变剔除粒度和绘制顺序，240 帧对照中三角形中位数由 50,840 增至 50,872，末帧有 152 个像素不同，RGB MAE 0.0189，峰值 83。两端使用相同选项时该帧像素一致。需要严格保持顺序时可关闭 `bakeColors`。

## 交付、封路与恢复

[关卡回放](../tools/three/reference/oil-replay.mjs)在第 2、3 步关闭主桥和北桥，第 4,200 步开放主桥。各端都执行 10,800 个固定步，每步一次真实绘制并等待完成，包含战斗、切镜头、存档、HUD 更新与冷热资源。两端每帧直连提交数的最小值和最大值均为 1,000。末帧 37 次绘制、51,454 个三角形。每端独立推进游戏内 180 秒，无显示器呈现和实时限速。部分专项和编译在同机并行，时间仅作本次采样记录。

| 640 × 400 | CPU P50 / P95 (ms) | 至队列完成 P50 / P95 (ms) | 超 16.67 / 25 ms |
| --- | ---: | ---: | ---: |
| WebGPU | 0.20 / 0.70 | 2.00 / 3.80 | 2 / 1 帧 |
| macOS Metal | 1.332 / 2.401 | 3.354 / 5.927 | 4 / 3 帧 |

另四条路线每 30 步画一帧。直达、绕行、重开桥分别第 4,855、8,508、8,611 步到站并点灯。一直封路守到结束仍无灯油，漏防三次第 2,699 步失守。检查点校验了路权、状态、实际交付和资源预算。失败后时钟冻结，此时每次主动检查单个搬运工都会继续累计查询字节。

分别从 Web 和 macOS 开始，在第 2,100、5,700、9,300 步落盘并换端换进程，分段仍按 30 步抽一帧。持续回放和两条恢复链的终档均为 268,709 B，SHA-256 都是 `7f13e035e6a28775a09b1c9a7024fc011c87140d0b692d91b92de73091a7f09f`。搬运工 `porter-23` 完成三次行程，身份、路段、进度和次数逐项相同。第一次要求检查接口的坐标也逐位一致，发现 X 相差 3.55 × 10⁻¹⁵ 米。仅对派生 XZ 采用四倍机器精度的尺度容差，保留其余字段和存档精确检查，全部路线重新通过。胜利后读档、重开及再保存的时钟为 10,800 → 0 → 59。新版槽位 `last-oil.v2` 不接管旧档。

9 对同路线、同时间截图各至多 1 个像素相差 1 级，末帧 RGB MAE 为 0.0000013。仅对指定检查点做图像比较。图片、资源就绪时刻与帧耗时没有写进存档。

## 独立路网对照

[采样脚本](../tools/three/reference/network-live.mjs)使用 1,024 节点、1,984 边的单图和 1,000 个实例。逐步对照 Node/Wasm 全量决策参考。两端各运行同步复制、原生直连各 360 帧，并互换第 180 步存档后倒序注册，再各运行 180 帧。共 1,800 帧，每帧一个批次提交 1,000 个盒体。封路时最多 875 个滞留，开放后归零，共 848 个改道。恢复时重算远场缓存，6 帧的直行优化计数不同，业务状态、存档及每组末帧 RGB 一致。[原始数据](rendering-54/network-live.json)

| 每端 360 帧 | 显式同步 | 原生绑定 |
| --- | ---: | ---: |
| 每步位姿回传 | 64,000 B | 0 B |
| Metal 渲染桥数组 P50 | 64,296 B | 296 B |
| Web 渲染桥数组 P50 | 64,328 B | 328 B |
| 两端各自的 GPU 实例载荷合计 | 23,805,916 B | 2,230,584 B |
| Metal 完成耗时 P50 | 1.305 ms | 1.468 ms |
| Web 完成耗时 P50 | 1.500 ms | 1.200 ms |

直连第一版仍走整批 68 B 写入。堵车时显式同步会跳过不变区间，整批写入反而增加约 2.8%。本轮将[通用实例流](../packages/three/src/stream.rs)中满足平面位姿、单位父变换、计算及缓冲容量约束的中型批次接入无损差分。512 条矩阵已达 32 KiB，先从这一档启用，4,096 条起保留原生自适应策略。低于门槛、带坡度或父变换的来源继续使用完整矩阵。两端此项载荷相对显式同步降低约 90.6%，代价是 GPU 展开、额外缓冲和配置写入。表中统计不含配置、顶点、纹理或 GPU 内部读写。时间包含初始化、保存和队列等待，单次数据不能证明稳定提速。

## 后台流送与移动宿主

- [流送接口](../packages/engine/STREAMING.md)支持本地 PNG、JPEG、WebP 字节。Rust 宿主用两个懒启动线程，浏览器用 Worker。关卡通过分区请求加载 128² 木板贴图，64 KiB 预算按解码后的像素计。流送器持有纹理，挂载者只借用。取消正在解码的请求会丢弃迟到结果，编解码器仍可能执行到结束。GPU 上传继续占用渲染路径。纯逻辑宿主无 RAF 时会等待结果。
- [独立解码验证](rendering-54/texture-stream.json)每端 90 帧、4 轮 1,024² PNG，12 次成功共 48 MiB，取消 3 次，损坏重试 1 次，峰值并发 2。解码在途时 Metal、Web 分别推进 14、5 帧。回收后压缩输入、基础纹理引用与几何占用归零。未测进程总内存、GPU 驱动内部缓存或远程下载。
- [移动宿主](../examples/mobile/JS.md)复用每次重绘取得的尺寸。处理微任务后，根据 RAF、异步任务、输入和生命周期决定是否继续绘制。自定义计时器宿主保守续帧。持续动画游戏仍请求帧。iOS、Android arm64 只做设备包构建，Android 开发签名及 16 KiB 对齐通过，iOS 尚需开发签名。没有打开窗口、启动模拟器或连接真机。功耗、发热、触控延迟、移动端帧率与 20 分钟长测仍待验收。
- Web、macOS、Android 与 iOS 的生产 `game.js` 均为 476,282 B，SHA-256 为 `c50371fd8b637a4e401df3006c13808be8075c0925c776b5cd5c3370b6191499`。采样包额外包含输入、时钟与检查驱动，另记构建标识。

## 回归与复现

Rust 工作区库测试通过 435 项，另跑 15 项默认忽略的专项全部通过。`cargo fmt --all -- --check`、world / three / js 三个库的 Clippy、严格 JS 测试（742 通过，3 个依赖外部检出的游戏用例跳过）、SDK 类型、生产包边界、Alpha-1 及 WebGPU 平面与三维回退图像验证通过。[风灯群岛巡港](rendering-54/guard.json)双端各绘制 540 帧，逻辑和玩法检查通过。末帧 RGB MAE 1.705，HUD 差异仍存在。全部使用离屏或无头宿主，未测试实体窗口。没有另设游戏专用协议或写入方。

复跑时按仓库工具链准备 three.js r188、WebGPU 浏览器与 macOS Metal。测量时预先构建 release，固定原生宿主及 Wasm 文件哈希，跳过相同引擎的重复构建。报告中的 `engineId` 标识底层源码，`buildId` 标识各自驱动包。关卡 JSON 只收录主线检查点和各分段末态，完整记录可由脚本重建。

```sh
node tools/three/build.mjs
node tools/three/sdk-usage.mjs
node packages/three/stream-check.mjs
node tools/three/reference/oil-replay.mjs
node tools/three/reference/oil-profile.mjs target/r54/profile
node tools/three/reference/oil-profile.mjs target/r54/reverse --reverse
node tools/three/reference/oil-profile.mjs target/r54/unlimited --unpaced
node tools/three/reference/network-live.mjs
node tools/three/reference/texture-stream.mjs target/r54/texture-stream.json
node tools/three/reference/beacon-replay.mjs target/r54/guard guard
cargo test --locked --workspace --lib
cargo test --locked -p tide3d -p tide3d-js -p tide3d-three --lib -- --ignored --test-threads=1
cargo tide verify alpha-1
cargo tide build examples/last-oil/main.ts --platform web
cargo tide build examples/last-oil/main.ts --platform macos
TIDE_GAME_SAMPLE=1 cargo tide build --platform ios --device examples/last-oil/main.ts
TIDE_GAME_SAMPLE=1 cargo tide build --platform android --device examples/last-oil/main.ts
```
