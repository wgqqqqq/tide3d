# Alpha-2 第六十四轮 · 主相机与原生 Pass 执行

[研发计划](engine-plan.zh-CN.md) · [发布包整帧](rendering-64/summary.json) · [A/B/C](rendering-64/abc-matched.json) · [Web 队列](rendering-64/web-submissions.json) · [桥调用](rendering-64/bridge.json) · [星环熔炉](rendering-64/orbit.json) · [最后一车灯油](rendering-64/oil.json)

**主相机的重复传输减少，CPU 耗时仍未改善。** 同机交错测试中，《星环熔炉》的 Metal 主相机均值从 0.453 增至 0.464 ms。普通发布包 Metal 离屏吞吐中位数提高 6.9%，WebGPU 十二次中位数下降 1.5%。两端同画质和逻辑校验通过。当前数据无法证明原生主相机加速或 Web 回退已经解决。

![星环熔炉同画质的离屏整帧吞吐和 Metal 三组 CPU 时间](rendering-64/frames.png)

## 从源码确定复用边界

对照 [R63 的 079b055](https://github.com/wgqqqqq/tide3d/commit/079b055a2e34e4f52b4b26cca573ecdc317b8559)。两款游戏的 TypeScript、公开 API 和画质配置均保持原样。以下为源码参考及本轮取舍，未对参考框架做跑分。

| 阅读位置 | Tide3D 采用的约束 |
| --- | --- |
| Bevy 0.20.1 [批次索引与维护](https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/render_phase/mod.rs#L1149-L1197)、[命令收集](https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/renderer/render_context.rs#L258-L307) | 批次可以跨帧存在。绘制顺序、活跃成员和命令提交仍须匹配本帧 |
| Filament [场景更新](https://github.com/google/filament/blob/4ba9a34739acd325f3fad13cbd5fde3ca8b33eac/filament/src/details/Scene.cpp#L559-L605)、[视图准备](https://github.com/google/filament/blob/4ba9a34739acd325f3fad13cbd5fde3ca8b33eac/filament/src/details/View.cpp#L815-L864) | 把世界变换的变化和视锥的变化分开。相机不动时仍检查移动物体和投影物体 |
| Filament [Pass 执行](https://github.com/google/filament/blob/4ba9a34739acd325f3fad13cbd5fde3ca8b33eac/filament/src/RenderPass.cpp#L1125-L1189)、[后处理](https://github.com/google/filament/blob/4ba9a34739acd325f3fad13cbd5fde3ca8b33eac/filament/src/PostProcessManager.cpp#L2554-L2665) | 复用命令布局和参数位置。采样绑定、实时参数、输入纹理的最新内容仍按执行次序生效 |
| three.js r188 [相机更新](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/src/cameras/Camera.js#L112-L129)、[WebGPU 后端](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/src/renderers/webgpu/WebGPUBackend.js#L1448-L1626) | 尊重公开矩阵和用户方法，保留每次绘制及资源依赖。合并提交时保证先前的读取发生在随后的改写之前 |

## 四条 P0

1. **持久化渲染命令**。[Rust 绘制计划](../src/render_world/draws/plan.rs)保留发生变换变化的绘制序号。[原生宿主](../packages/native-js/src/tree/resident.rs)将其与显式的布局、槽位和颜色编辑按序合并去重。[JS](../packages/three/scene-draws.js)沿用活动句柄的顺序，按连续区段校验凭证、几何和布局版本。遇到实时对象就回到普通路径。隐藏、释放和拒绝重试属于失效条件。
2. **完整 Pass 原生执行**。[Rust](../packages/native-js/src/targets_compact.rs)按附件保存展开后的命令、各行起点和对齐后的参数位置。普通绘制仍更新矩阵和实时值。每个附件最多容纳两份计划，允许两个滤镜轮流写同一目标，释放时一起回收。[SDK](../packages/three/target-commands.js)在读取本次 uniform 和采样绑定后，才允许单四边形、私有裁剪空间滤镜复用参数。只对不超过 64 个 f32 的参数块逐位检查，包含有符号零。命中时只提交附件和槽位，Rust 使用当前输入重新绘制。自定义回调、混合图层与最终合成仍有 JS 工作，尚未做到一次调用提交整帧。
3. **TS 与 Rust 增量同步**。[FrameSchedule](../packages/three/scene-frame.js)在成员布局、变换树、视锥数量与内容均未改变时省去裁剪平面数组。[FrameIndex](../src/render_world/frame.rs)按变换槽反查成员，处理重复实例和翻面。发布连续且变化槽数不超过成员数四分之一时只重测受影响成员。跳过发布、改视图或变换密集时回到完整检查。超出变动预算或绑定失败时拒绝旧选择并要求重建。目标在用户 getter 中被释放时，过期计划不能继续验证或提交。
4. **Web 性能回退**。[WebGPU 提交](../packages/three/src/web/commands.rs)在同步渲染链内让一台离屏相机与后续独立滤镜、最终合成共用编码器。下一台相机、可变场景写入和链结束都会提交尚未执行的工作。[面板](../packages/engine/ui.js)逐行比较含透明度的像素，独立绘制可按矩形局部上传。混合图层和保留前缀保守上传整图。[录制回放](../packages/three/src/tape.rs)保留局部拷贝和绘制次序。

## 同条件验收

Apple M4，macOS 27.2.1。原生用 QuickJS + Metal 离屏渲染，Web 用无头 Chromium 159.0.8154.113 WebGPU。固定[游戏](../examples/orbit-foundry/main.ts)和[维修输入](../examples/orbit-foundry/repair.json)，种子 42，模拟步长 1/60 秒。640×400 半浮点主色，4× MSAA，阴影，160×100 提亮与两遍模糊，最终合成 HUD。共 482 步，每步五次绘制通道调用。

### A/B/C 与主相机

[首组](rendering-64/diagnostics.json) · [反序组](rendering-64/reverse.json) · [计时记录](rendering-64/abc.json) · [两轮合并](rendering-64/abc-matched.json)

A 运行完整游戏，B 应用 7,295 次录制的表现变更并重画 HUD，C 从准备好的绘制输入开始重新编码并提交。每组按 ABC、BCA、CAB 排列，去掉 30 帧预热，先取 452 帧 CPU 均值，再取两组共六次均值的中位数。B−C 还包含表现应用、桥接和回放路径差异，不能直接当作主相机的独占耗时。

| 每帧 CPU ms | A 完整游戏 | B 表现回放 | C 绘制回放 | B−C |
| --- | ---: | ---: | ---: | ---: |
| Metal R63 | 1.1212 | 1.0055 | 0.1769 | 0.8286 |
| Metal R64 | 1.0970 | 1.0040 | 0.1807 | 0.8234 |
| WebGPU R63 | 0.3921 | 0.3681 | 0.0977 | 0.2704 |
| WebGPU R64 | 0.3908 | 0.3419 | 0.0780 | 0.2639 |

本轮现跑的基线与[上轮历史读数](alpha-2-rendering-63.zh-CN.md)存在差异。Metal 差距只缩小约 0.005 ms，B 渲染段 0.8982 → 0.8976 ms，C 自身增加约 0.004 ms。Web 的 B 与 C 都有下降。单看 B−C 会掩盖两边同时变化的情况。

[分段计时](rendering-64/camera.json)单独调用 A，按旧新、新旧等顺序交替各六次。每次保留 452 帧的平均值、P50 和 P95，再对同一列取六次中位数。视图收集、视锥与分类属于批次阶段的子项，不能重复相加。

| 原生主相机 ms | R63 均值 | R64 均值 | R63 P50 / P95 | R64 P50 / P95 |
| --- | ---: | ---: | ---: | ---: |
| 整次渲染调用 | 0.4525 | 0.4641 | 0.4325 / 0.5535 | 0.4365 / 0.5995 |
| 矩阵 | 0.0550 | 0.0557 | 0.0550 / 0.0635 | 0.0550 / 0.0650 |
| 批次 | 0.1865 | 0.1911 | 0.1800 / 0.2295 | 0.1835 / 0.2455 |
| 同步 | 0.1148 | 0.1163 | 0.1045 / 0.1490 | 0.1040 / 0.1515 |
| 提交 | 0.0781 | 0.0828 | 0.0730 / 0.1035 | 0.0765 / 0.1175 |

**主相机提速目标未达成。** 两轮 A/B/C 随附的阶段跟踪也显示主相机 0.446 / 0.463 → 0.522 / 0.507 ms。追加六次后，均值和 P95 仍有回退。R64 批次阶段中，收集、视图和分类分别占约 0.040、0.069、0.082 ms。另有 0.116 ms 同步，含实时绘制与 Rust 侧更新。稳定段仍需在 JS 检查布局、逐批次确认槽位，并允许临时对象在任意位置插入。下一步应对同一份已准备批次分别计量这些检查与 GPU 写入成本，保留材质访问器、翻面和中途失效的回归。

### 数据流与 Web 提交

- **主相机**。Metal 预热后平均每帧复用 200.69 个对象，实时扫描 2.06 个，约 28 个批次复用准备结果。成员与视锥校验数组 384 → 0 B/帧。仍会调用校验函数，并且每帧仍有约 30.92 行实例变换更新。`frameTests` 表示受校验保护的成员总数，不等于实际重测的包围球数。
- **滤镜**。Metal 三次后处理的稳定态数组每帧从 92 + 48 + 92 B 降至 0 B。含首次建表，整条维修路线的命令和参数数组合计 111,868 → 276 B。每次仍有附件和槽位参数，仍读取实时属性，仍执行 GPU Pass。HUD 合成平均约 1,889 B/帧。
- **Web**。合成纹理上传共 10,621,696 → 1,374,608 B，减少 87.1%。123 次上传中有 114 次局部更新，与原生端的总上传字节一致。Web 仍走普通滤镜命令协议。
- **[提交探针](rendering-64/web-submissions.json)**。同一 Web 构建分别按立即提交、拆出最终合成、合并执行和倒序执行。每次 482 帧分别提交 2,525、965、483 次。立即提交的数字包含 114 次独立纹理拷贝。默认相对 R63 的 965 次减少 482 次。没有减少实际绘制次数。
- **[桥调用](rendering-64/bridge.json)**。默认每帧 22.47 次，绘制类 10.36 次，和本轮复跑的 R63 相同。打开阶段计时是 44.47 次。命令复用减少参数数组载荷，跨语言调用次数没有继续下降。[材质预检](rendering-64/material-callbacks.json)的身份查询和注册回调继续为 0。

### 普通发布包

[首轮](rendering-64/paired.json)按旧新新旧新旧执行，[反序轮](rendering-64/confirmation.json)调换新旧。[汇总](rendering-64/summary.json)使用普通 release 构建，关闭 frame-tape。最多三帧在途，包含首帧和最终队列排空，排除初始化与截图。离屏吞吐不能推算显示刷新率、移动端表现或功耗。

| 宿主 | 版本 | CPU P50 / P95 ms | 离屏帧/秒中位数 | 六次范围 |
| --- | --- | ---: | ---: | ---: |
| Metal | R63 | 1.056 / 1.420 | 786.6 | 589–844 |
| Metal | R64 | 1.014 / 1.268 | 841.0 | 781–848 |
| WebGPU | R63 | 0.350 / 0.800 | 854.2 | 819–867 |
| WebGPU | R64 | 0.400 / 0.750 | 817.9 | 801–825 |

Metal 中位吞吐上升 6.9%，基线有一次低至 589 帧/秒。各轮范围重叠。阶段计时和发布包在不同运行中采集，不能把整帧变化归功于主相机。Web 首组六次中位吞吐下降 4.3%，CPU 均值 0.513 → 0.503 ms，等候队列空位的时间 0.647 → 0.710 ms。这项等待包含调度影响，不能当作纯 GPU 执行时间。

### Web 独立复核

在两款游戏和工程检查全部结束后，[额外运行 18 次](rendering-64/recheck.json)。A 为 R63 普通包，B 为 R64 普通包，C 为 R64 拆开最终合成的提交探针。按 ABC、CBA、BCA、ACB、CAB、BAC 轮换。三个设置在每个位置各出现两次。探针会额外观测 WebGPU 队列，单独汇总，未计入普通包。

| Web 离屏帧/秒中位数 | R63 | R64 | 变化 |
| --- | ---: | ---: | ---: |
| 首组各 6 次 | 854.2 | 817.9 | −4.3% |
| 追加各 6 次 | 828.3 | 841.8 | +1.6% |
| [合并各 12 次](rendering-64/web-12.json) | 832.0 | 819.9 | −1.5% |

合并后每次运行的 CPU 均值取中位数为 0.522 → 0.501 ms，队列等位为 0.663 → 0.708 ms。拆开合成探针六次中位数 806.2 帧/秒。两组结果方向相反，保留 Web 回退风险。下一步应分离首个 Pass 开始编码到首次提交的时间、GPU 完成时间与浏览器回调延迟，再决定何时应提前提交。

## 首版问题与复测

[首版诊断](rendering-64/initial-abc.json)和[首版发布包](rendering-64/initial-summary.json)单独保留。Metal B−C 从 0.8295 增至 0.9527 ms，发布包中位数从 822.6 降至 770.9 帧/秒。首版仅按附件保留一份命令。两个滤镜交替复用一个输出目标，导致首尾两次每帧各重传 92 B，中间一次为 0 B。第二版引入有上限的双槽计划，修复渲染中释放目标的过期引用，并精简受保护区段的读取。两版均未修改游戏代码。多项改动一起构建，无法从两次运行推断单个改动的时间贡献。

## 正确性与验证范围

- **《星环熔炉》逻辑与渲染**。双端均跑通普通、维修、超时路线，分别为 392、482、1,811 步。[六个终帧](rendering-64/orbit.json)与各自 R63 PNG 的哈希相同。两端普通和超时画面像素一致，维修画面有一个像素的最大通道差为 1。A/B/C 另校验同一宿主第 1、100、161、201、250、300、410、470、482 帧、绘制和三角形序列、表现录制与终帧。
- **《最后一车灯油》逻辑与渲染**。[回归](rendering-64/oil.json)绑定 1,000 个市场实体。直通第 4,855 步、绕行第 8,508 步送达。双路封锁保持黑灯，失败路线正确触发。第 4,200 步重开道路后第 8,611 步送达，库存增加一次。双向跨端接力分别在第 2,100、5,700、9,300 步交接，最终运行至 10,800 步。[18 条记录](rendering-64/oil.json)的存档和同端 PNG 哈希与 R63 一致，双端最大通道差为 1。三帧在途复跑的绘制和三角形摘要、存档与终图一致。该游戏与部分工程检查并行，仅按正确性回归解读。
- **窗口**。全程无头，两端使用真实 GPU 离屏渲染，未启动交互窗口。窗口输入、系统合成器和移动设备本轮未测。
- **工程检查**。Rust 工作区库测试 481 项通过，另跑 17 项默认忽略的测试通过。frame-tape 渲染桥 37 项及 4 项 GPU 测试、诊断宿主 2 项通过。严格 JS 测试通过 834 项，未设置外部检出变量的求是之城、OX 和 Hillclimb 3 项跳过。Rust 格式、原生和 Wasm 严格 Clippy、`node tools/three/sdk-usage.mjs`、`cargo tide verify alpha-1` 均通过。本轮没有偏离 RFC v1 的所有权划分。

## 复现

在基线和本次提交的独立检出中执行，使用相同的 three.js r188、系统与浏览器。基线先跑一组，第二组先跑新版。诊断构建开启 frame-tape，发布包关闭。每次使用独立的输出目录。

```bash
export THREE_DIR="$HOME/workspace/three.js"
out=target/r64-repro
for host in macos web; do
  node tools/three/reference/execution-abc.mjs "$out/abc" "$host" bloom
  node tools/three/reference/world-profile.mjs "$out/$host-1" "$host" pipeline orbit-foundry 3
  node tools/three/reference/world-profile.mjs "$out/trace-$host" "$host" trace orbit-foundry
done
node tools/three/reference/execution-abc.mjs "$out/camera" macos bloom --camera
node tools/three/reference/orbit-replay.mjs "$out/orbit"
node tools/three/reference/oil-replay.mjs "$out/oil" 3
node tools/three/reference/world-profile.mjs "$out/bridge" macos bridge orbit-foundry
TIDE_RENDER_TIMINGS=1 node tools/three/reference/world-profile.mjs "$out/timed" macos bridge orbit-foundry
node tools/three/reference/material-callbacks.mjs
for mode in immediate split grouped; do
  TIDE_WEB_QUEUE_PROBE="$mode" node tools/three/reference/world-profile.mjs "$out/$mode" web pipeline orbit-foundry 3
done
```

- 相机专项使用本轮的 `execution-abc.mjs`，只在基线检出中同步这一份测量脚本，保持其引擎、SDK 和业务包不变。
- 将两轮 A/B/C 目录按新旧身份传给 `node tools/three/reference/execution-compare.mjs OLD NEW REPEAT_OLD REPEAT_NEW`。它先检查每帧工作量摘要、输入、录制、图片和跨轮构建身份，再分别统计预热后均值与含首次建表的提交字节。
- 普通发布包按宿主分别传给 `node tools/three/reference/pipeline-compare.mjs DIR1 DIR2 ...`。该命令校验终帧、逻辑状态、设备和在途深度，按版本和探针分组。
