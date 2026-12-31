# Alpha-2 第六十五轮 · 批次准备、实例写入与提交时机

[研发计划](engine-plan.zh-CN.md) · [主相机](rendering-65/camera.json) · [A/B/C](rendering-65/abc-matched.json) · [发布包](rendering-65/summary.json) · [Web 复核](rendering-65/web-12.json) · [队列时序](rendering-65/web-submissions.json) · [星环熔炉](rendering-65/orbit.json) · [最后一车灯油](rendering-65/oil.json)

**重查实例身份的次数减少了 75%，Metal 主相机仍慢了 6.3%。** 在《星环熔炉》的同机对照中，Metal 主相机从 0.4491 增至 0.4776 ms，正式发布包 Metal 离屏吞吐降低 3.1%，WebGPU 提高 0.2%。两款游戏的逻辑、存档和采样画面通过回归。

![星环熔炉同画质离屏整帧吞吐和 Metal 三组 CPU 时间](rendering-65/frames.png)

## 先读源码，再确定复用边界

以 [R64 的 5f17bf9](https://github.com/wgqqqqq/tide3d/commit/5f17bf98f1f4c2830c925585743a0ac39ef96a42) 为基线。上一轮主相机的平面传输已降到 0 B，CPU 仍需准备批次。Web 也出现提交次数减半而吞吐略降的情况。本轮以三个可独立检验的问题组织实验。以下引用用于说明设计取舍，没有跨引擎跑分。

| 问题 | 源码参考 | 实现与约束 |
| --- | --- | --- |
| 跳过一帧是否必须重新查找全部实体 | Bevy [持久批次](https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/render_phase/mod.rs#L1149-L1197)和[视图准备](https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/view/mod.rs#L1175-L1240)，Filament [视图裁剪](https://github.com/google/filament/blob/4ba9a34739acd325f3fad13cbd5fde3ca8b33eac/filament/src/details/View.cpp#L806-L836) | 将成员身份、批次布局、变换版本分开。当前视图仍能淘汰旧成员 |
| 两行修改是否需要一份全表副本 | Bevy [范围写入](https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/render_resource/buffer_vec.rs#L187-L214)，three.js [WebGPU 属性更新](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/src/renderers/webgpu/utils/WebGPUAttributeUtils.js#L317-L357) | 修改前校验完整输入，在唯一常驻记录上合并颜色和矩阵，按区间写回 |
| 提前交出相机是否值得多提交一次 | Bevy [编码器结束](https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/renderer/render_context.rs#L282-L308)，Filament [渲染次序](https://github.com/google/filament/blob/4ba9a34739acd325f3fad13cbd5fde3ca8b33eac/filament/src/details/Renderer.cpp#L756-L818)与[命令执行](https://github.com/google/filament/blob/4ba9a34739acd325f3fad13cbd5fde3ca8b33eac/filament/src/RenderPass.cpp#L1125-L1161)，three.js [WebGPU 提交](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/src/renderers/webgpu/WebGPUBackend.js#L1620-L1625) | 保持同一队列与资源依赖，通过独立探针改变提交边界，计入尾部排空时间 |

### Rust 批次准备

[绘制计划](../src/render_world/draws/plan.rs)分别保存变换树拓扑版本和最近一次发布版本。连续发布时沿变换槽反查受影响的绘制。跳帧时重新比对每个成员的变换版本，仍可保留索引。换组或调整批次长度会重建目的偏移，拓扑未变的存活组保留原槽。拓扑变化时全部重新绑定。任何一行失败都撤销已推进的版本，重试不丢更新。64 个对象、68 个绘制成员的单测涵盖跨组复用和乱序，跳帧时身份查询从 68 降至 0。两组中替换一组为单行时只重新查询 1 行。

[同步层](../packages/three/scene-resources.js)删除绘制前的全批次清空循环。普通对象在本次绘制首次领取时初始化列表，[稳定区间](../packages/three/scene-frame.js)可借用原有成员。遇到动态插入只复制已访问的前缀。[连续命令](../packages/three/scene-draws.js)必须匹配当前绘制编号。上一次的非空列表不能让本次隐藏的批次继续参与渲染。仍需处理当前绘制顺序和活动对象。

另外参考 three.js [根相机更新](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/src/cameras/Camera.js#L112-L129)试过独立缓存相机矩阵。[四对交替试验](rendering-65/camera-trial.json)中，矩阵阶段每次 P50 的中位数从 0.0565 增至 0.0640 ms。多一次跨语言调用还需核对公开数组，已撤掉该实验。此探索数据不进入正式对照。

### 常驻实例原地写入

[桥接层](../packages/three/src/stream.rs)筛选同槽、同长度的普通实例包，两通道各不超过 `max(1, N/2)`。[渲染器](../src/driven/patch.rs)先检查顺序、边界和矩阵有限性，再归并两个有序通道。同一行可以同时改颜色和变换，按原有间隙策略最多写 8 段。矩阵变动使可见性失效，单条批次还会刷新分组。重复索引、无序、改槽、共享颜色、密集或平面流走原有全量路径。非法偏移或矩阵不能留下半份更新。

| 4096 行常驻批次，修改首尾矩阵及尾行颜色 | R64 | R65 |
| --- | ---: | ---: |
| CPU 为这次增量临时复制的整表字节 | 278,528 | 0 |
| GPU 更新 | 2 次，共 136 B | 2 次，共 136 B |
| 原样重发的 GPU 写入 | 0 B | 0 B |

旧路径按 4096 × 68 B 计算 CPU 副本，GPU 原先就能局部写入。新版[适配器测试](../packages/three/src/stream.rs)断言常驻数组地址不变、整表暂存容量为零、GPU 实例分配次数为零，并与完整同步核对。仍有颜色转换暂存和队列写入，不能从该测试推导整帧零复制。

### 提交时机与 Web 滤镜

[Web 后端](../packages/three/src/web/commands.rs)增加在主相机编码后立即提交的对照路径。后面的滤镜仍能复用编码器。[录制](../packages/three/src/tape.rs)保留真实的提交边界。引擎私有的[全屏滤镜](../packages/three/targets.js)满足独立离屏、单网格、可见、无覆盖材质、着色器未变等要求时，Web 直接写入[对齐的恒等矩阵](../packages/three/target-commands.js)，省去场景遍历和法线求逆。照常校验采样绑定与实时 uniform。混合图层、保留前缀、普通着色器或改写过的滤镜继续更新相机与对象。

## 同条件测试

Apple M4，macOS 27.2.1，QuickJS + Metal 离屏与无头 Chromium 159.0.8154.113 WebGPU。两份游戏 TypeScript 和公开创作 API 均未改动。沿用 RFC v1，新增调度开关仅供宿主诊断。没有打开交互窗口、启动移动模拟器或测量功耗。

[《星环熔炉》](../examples/orbit-foundry/main.ts)固定[维修输入](../examples/orbit-foundry/repair.json)、种子 42、1/60 秒模拟步、640 × 400 半浮点主色、4× MSAA 和阴影。每步保留主相机、160 × 100 提亮、两遍模糊与 HUD 合成，共五次渲染。普通发布包限制最多 3 帧在途，统计完整 482 帧及排空。无头吞吐反映连续任务处理能力，实际显示帧率和输入延迟仍需窗口与真机测试。

### A/B/C 与主相机

[首组数据](rendering-65/abc.json) · [首组对照](rendering-65/diagnostics.json) · [反序对照](rendering-65/reverse.json) · [合并明细](rendering-65/abc-matched.json)

A 运行完整游戏，B 重放 7,295 次表现变更并重画 HUD，C 重新编码与提交已准备的绘制输入。诊断构建开启 frame-tape。每个版本执行两组 ABC、BCA、CAB，前 30 帧预热，再取 452 帧 CPU 均值，表中取六次均值的中位数。两组颠倒版本顺序。B−C 还包括表现应用、桥接和两种回放路径本身的差异。

| 每帧 CPU ms | A 完整游戏 | B 表现回放 | C 绘制回放 | B−C | B 内渲染段 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Metal R64 | 1.0744 | 0.9940 | 0.1803 | 0.8137 | 0.8870 |
| Metal R65 | 1.0750 | 1.0467 | 0.1757 | 0.8710 | 0.9329 |
| WebGPU R64 | 0.3636 | 0.3584 | 0.0880 | 0.2705 | 0.3480 |
| WebGPU R65 | 0.3390 | 0.3125 | 0.0818 | 0.2308 | 0.3028 |

Metal 的 A 基本持平。C 缩短约 0.005 ms，B 增加约 0.053 ms。在新版的两种执行顺序中，B 的三次均值分别落在 1.078–1.145 ms 和 0.983–1.015 ms，组间波动明显。Web 的 B 渲染段缩短约 0.045 ms。两端差值均来自诊断构建，不能用它们推算普通发布包吞吐。

[单独测量 Metal 主相机](rendering-65/camera.json)。两版交错各六次，按每次预热后的均值、P50、P95 分别取中位数。各列独立统计，分段中位数之和不必等于总时间。

| 主相机 ms | R64 均值 | R65 均值 | R64 P50 / P95 | R65 P50 / P95 |
| --- | ---: | ---: | ---: | ---: |
| 整次调用 | 0.4491 | 0.4776 | 0.4230 / 0.5690 | 0.4480 / 0.6280 |
| 矩阵 | 0.0549 | 0.0673 | 0.0545 / 0.0625 | 0.0660 / 0.0775 |
| 批次 | 0.1852 | 0.1896 | 0.1775 / 0.2380 | 0.1805 / 0.2475 |
| 同步 | 0.1120 | 0.1180 | 0.1005 / 0.1495 | 0.1045 / 0.1620 |
| 提交 | 0.0787 | 0.0841 | 0.0730 / 0.1115 | 0.0760 / 0.1275 |

主相机的身份查询从 1,985 行减至 495 行，索引复用从 93,604 行增至 95,094 行。两版均有 13,424 个已准备批次和 15,050 行变换变更。批次内部的收集从 0.0387 降至 0.0369 ms，视图从 0.0668 增至 0.0688 ms，分类从 0.0797 增至 0.0838 ms。合计没有变快。矩阵分段增加 0.0124 ms，是主相机回退中变化最大的单项。

[桥调用](rendering-65/bridge.json)两版默认均为每帧 22.47 次，绘制组 10.36 次，时钟组 2.00 次。在 R65 开启逐 Pass 计时后总数为 44.47 次。另保留[串行分段](rendering-65/phases.json)和[材质回调对照](rendering-65/material-callbacks.json)。这些仪器读数不混入发布包中位数。

### WebGPU 提交时机

[原始记录](rendering-65/web-submissions.json) · [分组结果](rendering-65/summary.json)。同一 Wasm、同一 SDK、相同绘制和终帧。合并、提前相机、拆出合成按六种排列轮换，逐次提交只在首尾各测一次。时间为各轮 482 帧均值的中位数。首次和末次从 CPU 开始本帧算起，包括初始化。回调从最后一次进入 `queue.submit` 到完成 Promise 的回调被执行，包含已排队工作与浏览器调度。最多三帧在途，回调可与后续帧重叠，不能与 CPU 或等待时间相加。

| 提交方式 | 提交次数 | 首次 ms | 末次 ms | 回调 ms | 等位 ms | 离屏帧/秒 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 逐次提交 | 2,525 | 0.3773 | 0.5111 | 3.0065 | 0.7150 | 800.6 |
| 主相机提前提交 | 965 | 0.3573 | 0.4730 | 3.0105 | 0.7368 | 809.0 |
| 最终合成前拆分 | 965 | 0.4108 | 0.4748 | 2.9758 | 0.7253 | 815.5 |
| 整链合并，默认 | 483 | 0.4250 | 0.4684 | 2.8756 | 0.7050 | 840.2 |

提前交出主相机让首次提交提早约 0.068 ms，但从最后提交到回调的间隔增加了约 0.135 ms，等位也增加了约 0.032 ms。两种 965 次提交的方案结果不同。三组各六次的吞吐范围互相重叠，整链合并的中位数最高，保留为默认。探针本身会拦截队列调用，不能把这组结果混入正常构建，或当成 GPU 时间戳。


### 普通发布包

[首轮交错](rendering-65/paired.json)与[反向交错](rendering-65/confirmation.json)各测三次。所有专项和游戏回归结束后，Web 另做[六对复核](rendering-65/recheck.json)。表中列出 Metal 六次、[Web 十二次](rendering-65/web-12.json)的中位数。CPU 的均值、P50、P95 是每次运行独立统计后再取中位数，等位指达到在途帧数上限后的等待，排空另计入总吞吐。

| 平台 | CPU 均值 ms | CPU P50 / P95 ms | 等位 ms | 离屏帧/秒 | 范围 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Metal R64 | 1.1545 | 1.011 / 1.310 | 0.0363 | 833.7 | 802.5–845.9 |
| Metal R65 | 1.1694 | 1.025 / 1.377 | 0.0564 | 807.7 | 738.3–841.1 |
| WebGPU R64 | 0.4958 | 0.300 / 0.700 | 0.6913 | 835.1 | 720.0–872.6 |
| WebGPU R65 | 0.4648 | 0.300 / 0.700 | 0.7269 | 837.0 | 786.6–866.3 |

Metal 吞吐降低 3.1%，CPU 和等位时间均上升。Web 前六对 835.1 → 834.4 帧/秒，复核六对 831.8 → 842.1，合并后提高 0.2%，处于观测波动范围内。每帧 CPU 均值的中位数降低约 0.031 ms，等位增加约 0.036 ms。分项中位数不能精确相加。Web 本轮与 R64 持平，还不能证明此前的回退已消除。

下一轮先对[原生变换同步](../packages/native-js/src/tree/scan.rs)中的属性读取、变换树更新和公开矩阵回写分别计时，固定工作目录、构建与输入复核。批次查询已显著减少，仍要检查每帧分类与同步。Web 的完成 Promise 同时包含队列和浏览器回调延迟，要用独立 GPU 时间戳区分，再决定是否调整提交策略。当前证据不支持为业务 API 增加手动调度参数。

## 首版问题与交叉验证

首版在模块初始化时为 Web 滤镜创建 84 个 f32 的恒等矩阵头。在这个版本上，[Metal 主相机](rendering-65/draft-camera.json)从 0.4523 增至 0.4667 ms，其中矩阵段从 0.0552 增至 0.0664 ms。[A/B/C](rendering-65/draft-abc-matched.json) 的 Metal B−C 从 0.8059 增至 0.8190 ms，Web 从 0.2715 降至 0.2360 ms。[发布包 Metal 六次中位数](rendering-65/draft-summary.json)从 797.2 降至 792.2 帧/秒，[Web 十二次中位数](rendering-65/draft-web-12.json)从 831.6 降至 796.2 帧/秒。保留这些读数以说明为什么继续拆分，未与定版数据混合。

### 交叉更换 SDK 和宿主

固定游戏，在两个版本的 SDK 与两个版本的宿主间交叉。Web 使用 Wasm 与配套驱动，Metal 使用原生诊断包。每端顺序为 ABDC、BCAD、CDBA、DACB。各组合四次，在四个位置各出现一次。这里的 A–D 标记构建组合，与前文三种执行模式独立。

[Web 发布包](rendering-65/web-cross.json) · [Metal 相机专项](rendering-65/native-cross.json)

| 组合 | SDK | 宿主 | Web CPU ms | Web 等位 ms | Web 帧/秒 | Metal 主相机 ms | 其中矩阵 ms |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| A | R64 | R64 | 0.5238 | 0.7796 | 759.6 | 0.4397 | 0.0543 |
| B | R65 | R64 | 0.4958 | 0.7801 | 787.4 | 0.4594 | 0.0564 |
| C | R64 | R65 | 0.5614 | 0.7733 | 751.4 | 0.4466 | 0.0549 |
| D | R65 | R65 | 0.5112 | 0.7890 | 773.1 | 0.4516 | 0.0651 |

在两个 Web 宿主上，首版 SDK 的 CPU 均值都较低，但切换宿主后的队列等待不能用同一方向解释。Metal 的矩阵段耗时增加集中在 D 组合。D 的两个单独变更也需要拆开核对。

### 固定 R65 宿主，分离两项 SDK 改动

顺序为 DEGF、EFDG、FGED、GDFE。D 为首版。E 在 R64 基础上只换入本轮的 scene 系列批次同步模块。F 只换入 targets.js 和 target-commands.js 的滤镜修改。G 保留两项改动，把 84 个 f32 的初始化推迟到首个 Web 私有滤镜请求时。普通包与相机专项分别校验业务包哈希，两种工具附加的诊断代码不同。

[Web 滤镜实验](rendering-65/filter-web.json) · [Metal 滤镜实验](rendering-65/filter-trial.json)

| R65 宿主下的 SDK 变体 | Web CPU ms | Web 等位 ms | Web 帧/秒 | Metal 主相机 ms | 其中矩阵 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| D 批次和滤镜均更新 | 0.4872 | 0.7251 | 813.2 | 0.4592 | 0.0663 |
| E 仅批次更新 | 0.4972 | 0.7160 | 827.4 | 0.4563 | 0.0558 |
| F 仅滤镜更新 | 0.5003 | 0.6983 | 816.4 | 0.4725 | 0.0575 |
| G 两项更新，首次使用时创建滤镜矩阵 | 0.4692 | 0.7177 | 840.4 | 0.4704 | 0.0573 |

G 不再要求 QuickJS 为 Web 专用参数分配内存。它在这组 Web 试验中 CPU 均值最低，Metal 矩阵段也较低，但 Metal 整次相机均值反而高于 D。初始化只发生一次，无法据此断定每帧矩阵耗时变化的内部原因。采用 G 的按需分配方式后，保留相同 Rust 宿主与 Wasm，重新生成业务包并复跑正式测试。同一引擎和诊断包哈希下，G 的四次矩阵 P50 为 0.055–0.057 ms，定版六次为 0.065–0.067 ms。两组启动目录和执行时段不同。专项中观察到的收益没有复现。不能据此把某个 JS 初始化操作、Rust 计算或运行时布局当作已确认的根因。

## 逻辑、渲染与宿主

- **《星环熔炉》**。[普通、维修、超时三条路线](rendering-65/orbit.json)在两端分别执行 392、482、1,811 步，六张终帧与对应 R64 PNG 哈希一致。跨端普通和超时逐像素一致，维修只有 1 个像素的最大通道差为 1。A/B/C 另对第 1、100、161、201、250、300、410、470、482 帧进行同端跨版本比对，采样、绘制量、三角形、逻辑和录制均匹配。
- **《最后一车灯油》**。[18 条记录](rendering-65/oil.json)每帧绑定 1,000 个市场实例。直达第 4,855 步、绕行第 8,508 步送达。封路时灯塔保持熄灭，失败分支触发。重新开路后第 8,611 步送达并入库一次。两端分别连续渲染 10,800 帧，另在第 2,100、5,700、9,300 步双向交接进程，检查重开、存档和结局。全部记录的同端终图和存档哈希与 R64 一致。跨端最大通道差为 1。三帧在途与串行结果匹配。该回归与工程检查部分并发，计时仅供排障。
- **宿主**。实际启动了无头 Chromium 和原生离屏宿主，均使用 GPU。交互窗口、移动端、真机热稳定性未测。
- **工程检查**。工作区 Rust 库测试 484 通过，另外执行默认忽略的 17 项并通过。frame-tape 桥 38 项及 4 项适配器测试、诊断宿主 2 项、PBR 适配器测试通过。严格 JS 测试 837 通过，求是之城、OX 和 Hillclimb 三项因未指定外部检出而跳过。Rust 格式、库及相关测试的严格 Clippy、Wasm 与诊断构建检查、`node tools/three/sdk-usage.mjs`、`cargo tide verify alpha-1` 均通过。为适配当前 Clippy，[PBR 测试](../tests/three_pbr.rs)按固定 8 元素数组切分贴图变换，断言与渲染未变。

## 复现

在 R64 与当前版本的独立检出中，使用相同的 three.js r188 和浏览器。诊断与普通包通过工具各自构建。正式采集前固定两份构建，逐次校验源码摘要、可执行程序、Wasm 和业务包哈希。不同轮次换用空输出目录。以下命令可重跑单次。

```bash
export THREE_DIR="$HOME/workspace/three.js"
out=target/r65-repro
for host in macos web; do
  node tools/three/reference/execution-abc.mjs "$out/abc" "$host" bloom
  node tools/three/reference/world-profile.mjs "$out/$host" "$host" pipeline orbit-foundry 3
  node tools/three/reference/world-profile.mjs "$out/trace-$host" "$host" trace orbit-foundry
done
node tools/three/reference/execution-abc.mjs "$out/camera" macos bloom --camera
node tools/three/reference/world-profile.mjs "$out/bridge" macos bridge orbit-foundry
TIDE_RENDER_TIMINGS=1 node tools/three/reference/world-profile.mjs "$out/timed" macos bridge orbit-foundry
node tools/three/reference/material-callbacks.mjs
node tools/three/reference/orbit-replay.mjs "$out/orbit"
node tools/three/reference/oil-replay.mjs "$out/oil" 3
```

在本轮检出中比较结果。相机对照按实际执行的先后顺序传入两个版本相同次数的目录，第一份为基线。Web 提交探针单独运行，普通包测量时取消该环境变量。

```bash
node tools/three/reference/execution-compare.mjs OLD NEW REPEAT_OLD REPEAT_NEW
node tools/three/reference/execution-compare.mjs --camera OLD1 NEW1 NEW2 OLD2
for mode in immediate camera split grouped; do
  TIDE_WEB_QUEUE_PROBE="$mode" node tools/three/reference/world-profile.mjs "$out/$mode" web pipeline orbit-foundry 3
done
node tools/three/reference/pipeline-compare.mjs "$out"/{immediate,camera,split,grouped}
cargo test --locked -p tide3d --lib render_world::draws
cargo test --locked -p tide3d --lib driven::patch
cargo test --locked -p tide3d-three --features frame-tape --lib resident_draw_edits_match_a_full_sync -- --ignored
```
