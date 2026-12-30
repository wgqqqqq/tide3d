# Alpha-2 第六十三轮 · 持久绘制、批量合成和增量材质验证

[研发计划](engine-plan.zh-CN.md) · [普通发布包](rendering-63/summary.json) · [两轮 A/B/C](rendering-63/abc-matched.json) · [桥调用](rendering-63/bridge.json) · [材质回调](rendering-63/material-callbacks.json) · [《星环熔炉》](rendering-63/orbit.json) · [《最后一车灯油》](rendering-63/oil.json)

**跨语言调用下降，原生渲染准备的时间目标未达成。** 《星环熔炉》在相同计时条件下每帧减少 9 次 QuickJS → Rust 调用，默认设置共减少 31 次。Metal 的表现回放与绘制回放差值从同机复跑的 0.847 增至 0.889 ms。WebGPU 的差值从 0.294 降至 0.276 ms。两款游戏同端跨版本的验收画面保持一致。

![星环熔炉的发布包六次离屏吞吐和独立诊断构建 A/B/C CPU 用时](rendering-63/frames.png)

## 先明确可复用的状态

对照版本为 [R62 的 db57663](https://github.com/wgqqqqq/tide3d/commit/db57663e13a47a3458054ef69e84385fc8941339)。先检查三个成熟实现里哪些工作可以跨帧复用，哪些写入仍需在绘制现场发生。

| 源码 | 采用的做法 | 约束 |
| --- | --- | --- |
| Bevy 0.20.1 [批次维护](https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/render_phase/mod.rs#L1149-L1197)、[按需诊断](https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/diagnostic/mod.rs#L37-L49) | 绘制成员和本轮执行结果分开保存，计时由观察者开启 | 视图变化仍要裁剪，发生拓扑重排必须重绑 |
| Filament [命令执行](https://github.com/google/filament/blob/4ba9a34739acd325f3fad13cbd5fde3ca8b33eac/filament/src/RenderPass.cpp#L1125-L1216)、[后处理](https://github.com/google/filament/blob/4ba9a34739acd325f3fad13cbd5fde3ca8b33eac/filament/src/PostProcessManager.cpp#L2554-L2665) | 保持命令和附件依赖的顺序，批量提交稳定布局上的参数 | 后一条命令可能观察前一条的矩阵。不能在遍历前一次性预读全部 uniform |
| Filament [材质写入](https://github.com/google/filament/blob/4ba9a34739acd325f3fad13cbd5fde3ca8b33eac/filament/src/details/MaterialInstance.cpp#L230-L274)、three.js r188 [矩阵乘法](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/src/math/Matrix4.js#L564-L603) | 区分可缓存的绑定和可变值，保留矩阵运算次序和中间精度 | JS 允许原地改数组和重写方法，单看版本号会漏更新 |

### 三条 P0

1. **Rust 持久渲染执行**。[原生视图](../packages/native-js/src/tree/frame.rs) 按拓扑代次缓存实体到变换槽位的对应关系。重绑失败时丢弃绑定，保留原始 ID 供重试。[Rust 绘制计划](../src/render_world/draws/plan.rs) 在稀疏更新时沿反向索引定位目标行，已排序时跳过排序。超过四分之一后改按绘制顺序扫描。[JS 绘制表](../packages/three/scene-draws.js) 以序号和批次凭证验证复用，单独改调色板槽位只传四个数。跨区段借用成员列表，插入实时对象时只复制已经遍历的前缀。裁剪、翻面、材质首读与 GPU 资源释放仍随当前帧生效。
2. **原生 HUD 和后处理批量执行**。[命令编码](../packages/three/target-commands.js) 在最多 16 条绘制的小型紧凑通道中，按顺序记录尚未公开的矩阵输入，随该 Pass 一起交给 [Rust](../packages/native-js/src/targets_compact.rs) 计算模型视图和法线矩阵。任一矩阵在 JS 首次读取时立即兑现，已公开矩阵、自定义方法、密封对象与不支持的布局保留即时路径。允许同一批混用两种行。未变的采样器仍按顺序读取，首个变化时才复制此前的句柄。HUD 的[面板定位](../packages/engine/ui.js) 利用平面局部变换的已知形式，保留父级视图和公开矩阵。
3. **增量材质验证**。由 [JS](../packages/engine/identity.js) 按游戏与变换订阅弱持有验证计划。[Rust](../packages/native-js/src/tree/materials.rs) 缓存材质首次出现的顺序，重复引用存为索引。相同前缀可跳过哈希重建和反向查询，首次错位从此处修复，避免前缀 getter 被调用两次。隐藏物体、公开 children 顺序、覆盖的遍历方法、数组槽位和无版本的材质字段仍须检查，整体仍有线性遍历。

游戏继续调用原来的渲染 API。两款游戏 TypeScript、场景和画质均改动 0 行。执行层没有引入游戏名称、对象数量、手写资源 ID 或特定画面分支。

## 跨语言调用减少在哪里

下表来自单独的[原生桥诊断](rendering-63/bridge.json)，只统计插桩覆盖的 QuickJS → Rust 调用。482 帧中去掉 30 帧预热。计时开启和关闭各重复两次，校验设备、游戏检查点和终帧。

| 每帧均值 | R62 | R63 开阶段计时 | R63 默认 |
| --- | ---: | ---: | ---: |
| 桥调用合计 | 53.48 | 44.47 | 22.47 |
| 其中绘制类 | 19.36 | 10.36 | 10.36 |
| 计时调用 | 24.00（原 other 分组） | 24.00 | 2.00 |

- 同计时条件减少约 9 次。其中约 6 次来自合成矩阵随绘制提交，另 3 次来自[一次读取四项绘制统计](../packages/three/render-stats.js)。主相机、三个滤镜和最终合成仍依次执行。
- 另 22 次来自关闭逐 Pass 时钟。默认情况下 `renderer.info.tide` 中的 `matrixMs`、`batchMs`、`syncMs`、`submitMs` 为 `null`。绘制与上传计数保留。需要时设置 `renderer.info.measureTimings = true`，阶段诊断自动启用。桥探针自身也会计时，调用减少不能直接折算成毫秒。
- [反向探针](../tools/three/reference/material-callbacks.mjs) 在两个版本的 452 次材质预检中各命中 452 次。Rust → JS 的材质身份 `has` 回调从 10,396 次降至 0。每帧约 23 次，未加到上表。检查点和 PNG 哈希不变。探针只计数。
- 新批次用两个 16 元素 f64 输入快照替代 41 个 f32 输出值。每条合格行的提交载荷增加 92 B。旧回调还直接读写 JS 数组，这些访问没有单独计入旧载荷。快照和延迟公开也有分配成本。

## 《星环熔炉》完整帧

Apple M4、macOS 27.2.1，QuickJS + Metal 离屏与无头 Chromium 159.0.8154.113 WebGPU。固定[游戏入口](../examples/orbit-foundry/main.ts)、[维修路线](../examples/orbit-foundry/repair.json)、seed 42 和 60 Hz 步长。640×400 半浮点主色、4× MSAA、阴影、160×100 提亮与两遍模糊、带 HUD 的合成。每步五次渲染，482 步。

[交替组](rendering-63/paired.json)用旧新新旧新旧，[反序组](rendering-63/confirmation.json)交换新旧。普通发布包关闭录制，最多三帧在途，计入首帧和最终排空，排除设备与游戏初始化、截图。CPU 列取各次同名指标的中位数。不同运行的极值全部保留。

| 宿主 | 版本 | CPU P50 / P95 ms | 离屏帧/秒中位数 | 六次范围 |
| --- | --- | ---: | ---: | ---: |
| Metal | R62 | 1.063 / 1.397 | 800.2 | 758–815 |
| Metal | R63 | 1.039 / 1.450 | 803.5 | 697–839 |
| WebGPU | R62 | 0.400 / 0.800 | 860.6 | 747–878 |
| WebGPU | R63 | 0.400 / 0.800 | 817.6 | 781–867 |

Metal 的中位数增加 0.4%，P95 变差，不能据此宣布加速。Web 吞吐回退 5.0%，CPU 均值 0.527 → 0.530 ms，在途队列等位 0.622 → 0.666 ms。后者包含调度影响，无法反推出 GPU 硬件耗时。[单独的 Web 队列实验](rendering-63/web-submissions.json)中，依次切换立即提交、拆开屏幕合成和合并提交，再倒序执行。相同画面和绘制量下，每次分别提交 2,411、1,447、965 次。R63 沿用 R62 的合并策略。

### 独立复核

[追加的 30 次交替运行](rendering-63/recheck.json)在工程检查和两款游戏回归结束后串行执行。Web 以 R62 为 A、R63 为 B，重复三次 ABBA。中位数 829.1 → 833.9 帧/秒。CPU 均值 0.550 → 0.517 ms，等位 0.651 → 0.652 ms。首组的降幅没有稳定复现。把同一版本的两组共 12 个吞吐样本一起取中位数，结果仍为 846.8 → 820.1 帧/秒，下降 3.1%。保留 Web 吞吐回退风险。

Metal 只用 R63 同一个发布包，分别跑 ABC、CBA、BCA、ACB、CAB、BAC，每种设置在每个位置各出现两次。B 在渲染器初始化前隐藏批量矩阵能力，记录额外探针哈希。C 只打开计时。此处字母只表示设置，下面的表现回放实验独立进行。

| 设置 | 6 次离屏帧/秒中位数 | CPU 均值 ms | CPU P95 ms |
| --- | ---: | ---: | ---: |
| A 默认批量 | 821.9 | 1.171 | 1.350 |
| B 逐绘制即时计算 | 807.2 | 1.190 | 1.489 |
| C 批量并开启阶段计时 | 781.8 | 1.211 | 1.552 |

单独关掉批量矩阵后，绘制类桥调用从 10.36 恢复到 16.36 次。开启批量时这组发布包的 CPU 均值中位数低约 0.019 ms，三组吞吐范围重叠。该对照支持保留批量路径，收益不足以解释整个准备差距。下一步应优先实测主相机每个批次仍要经过的同步与绑定工作，并分别量化快照分配与实时字段读取。

## A/B/C 归因

[诊断原始数据](rendering-63/abc.json) · [首组](rendering-63/diagnostics.json) · [反序组](rendering-63/reverse.json) · [合并校验](rendering-63/abc-matched.json) · [阶段跟踪](rendering-63/phases.json)

A 推进完整玩法。B 应用录制的 7,295 次表现变更并重绘 HUD。C 回放准备好的资源和绘制输入，仍编码并提交。每组按 ABC、BCA、CAB 运行，去掉 30 帧预热后取 452 帧 CPU 均值，每个模式汇总两组共六次均值取中位数。B−C 包括表现差分应用、桥调用、渲染准备和执行路径差异。各列单独四舍五入。

| 每帧 CPU ms | A 完整游戏 | B 表现回放 | C 绘制回放 | B−C |
| --- | ---: | ---: | ---: | ---: |
| Metal R62 | 1.1114 | 1.0391 | 0.1918 | 0.8473 |
| Metal R63 | 1.0787 | 1.0618 | 0.1732 | 0.8886 |
| WebGPU R62 | 0.4070 | 0.3944 | 0.1000 | 0.2944 |
| WebGPU R63 | 0.3927 | 0.3727 | 0.0965 | 0.2762 |

[R62 上次报告](alpha-2-rendering-62.zh-CN.md)的 0.861 ms 是历史读数。用本轮重跑的对照，Metal 差距扩大 0.0413 ms，其中 B 增加 0.0227 ms、C 减少 0.0186 ms。首组 0.8153 → 0.8981 ms，反序组 0.8621 → 0.8814 ms。原生 A 的渲染段 0.933 → 0.903 ms，B 的渲染段 0.930 → 0.949 ms。B 的差分应用 0.0362 → 0.0364 ms。现有证据无法把差距归给单个 Rust 函数。

| 原生详细 A 组 | R62 两次 | R63 两次 |
| --- | ---: | ---: |
| 主相机 ms | 0.440 / 0.544 | 0.484 / 0.461 |
| 其中分类 ms | 0.081 / 0.098 | 0.086 / 0.081 |
| 其中同步 ms | 0.108 / 0.135 | 0.124 / 0.116 |
| 三个滤镜合计 ms | 0.107 / 0.109 | 0.103 / 0.106 |
| 带 HUD 的合成 ms | 0.189 / 0.226 | 0.206 / 0.201 |

这组插桩数据独立采集。主相机还占最大一段，平均每帧约 28 个批次复用准备结果、194 个成员复用索引，30.92 行变换更新。合成提交载荷 1,337 → 1,889 B/帧，整条路线的合成纹理上传量仍为 1,374,608 B。单独跟踪的材质检查 0.0818 → 0.0814 ms。即便省下身份查询，仍有公开树顺序和实时字段的读取成本。

### 保留试错过程

[第一版 A/B/C](rendering-63/initial-abc.json) 和 [第一版发布包](rendering-63/initial-summary.json) 对应尚未合入的中间构建。原生 B−C 为 0.8351 → 0.8967 ms，发布包中位数为 776 → 754 帧/秒。严格测试还发现统计对象为 null 时会抛错。修复后，离屏相机读取原生灯光的私有矩阵，避开错误信息的提前拼接，并减少未变采样器和空命令的分配。原生跟踪终帧复查矩阵由 9 个降至 3 个。最终结果用新业务包 ID 重测，独立列出，不与中间版本混算。

## 正确性与边界

- **《星环熔炉》**。两个诊断构建、两轮各模式在同一宿主的第 1、100、161、201、250、300、410、470、482 帧图像一致。逐帧绘制、三角形摘要和表现录制均通过校验。另跑[普通通关、维修与超时](rendering-63/orbit.json)，分别为 392、482、1,811 步。六个终帧与各自的 R62 文件逐字节一致。两端通关、超时图像像素相同，维修图像仅一个通道值相差 1。
- **《最后一车灯油》**。[双端路线与跨进程恢复记录](rendering-63/oil.json)覆盖 1,000 个动态实体。直通第 4,855 步送达，绕行第 8,508 步送达。双路封死保持暗灯，失败路线触发失败。第 4,200 步重开后第 8,611 步送达，仅结算一次。双向跨端交接分别在 2,100、5,700、9,300 步存读档，至 10,800 步结束。18 条记录的终图、存档和状态均与各自 R62 记录一致，跨端最大通道差为 1。三帧在途的工作量摘要、终图和存档也一致。与检查任务部分并行，此处只作正确性回归。
- **工程检查**。工作区 Rust 库测试通过 476 项，另跑 17 项忽略测试通过。带 frame-tape 的渲染桥通过 37 项和 4 项 GPU 测试，诊断宿主通过 2 项。严格 JS 测试通过 825 项，未设置外部游戏检出环境变量，跳过求是之城、OX 和 Hillclimb 三项。Rust 格式、原生和 Wasm 严格 Clippy、`node tools/three/sdk-usage.mjs` 与 `cargo tide verify alpha-1` 通过。
- **运行范围**。仅验收无头逻辑和真实 GPU 离屏渲染。没有打开窗口，未测显示刷新、移动真机或功耗。

## 复现

在两份独立检出分别运行。同一轮的普通构建和诊断构建使用各自的 release 二进制与 Wasm。保留引擎、业务包和输入身份。下面列出单轮命令。

```bash
export THREE_DIR="$HOME/workspace/three.js"
out=target/r63-repro
for host in macos web; do
  node tools/three/reference/execution-abc.mjs "$out/abc" "$host" bloom
  node tools/three/reference/world-profile.mjs "$out/$host-1" "$host" pipeline orbit-foundry 3
  node tools/three/reference/world-profile.mjs "$out/trace-$host" "$host" trace orbit-foundry
done
node tools/three/reference/orbit-replay.mjs "$out/orbit"
node tools/three/reference/oil-replay.mjs "$out/oil" 3
node tools/three/reference/world-profile.mjs "$out/bridge" macos bridge orbit-foundry
TIDE_RENDER_TIMINGS=1 node tools/three/reference/world-profile.mjs "$out/timed" macos bridge orbit-foundry
TIDE_IMMEDIATE_MATRICES=1 node tools/three/reference/world-profile.mjs "$out/immediate" macos bridge orbit-foundry
node tools/three/reference/material-callbacks.mjs
```

1. 第二组交换新旧顺序并更换输出目录。在 R63 执行 `node tools/three/reference/execution-compare.mjs OLD NEW REPEAT_OLD REPEAT_NEW`，传入四个 A/B/C 目录。两参数模式仍可独立检查一组。
2. 用 `node tools/three/reference/pipeline-compare.mjs DIR1 DIR2 ...` 汇总同宿主普通包。队列、计时和矩阵探针分组。Web 队列可通过 `TIDE_WEB_QUEUE_PROBE` 选择 `immediate`、`split`、`grouped`。原生发布包对照沿用上述计时和矩阵环境变量，将模式改成 `pipeline orbit-foundry 3`。
3. R62 只需运行默认桥诊断。做反向查询计数时将 R63 的 `material-callbacks.mjs` 复制到 R62 同一位置，两个版本均不改游戏和渲染器。矩阵与计时开关仅用于 R63。
