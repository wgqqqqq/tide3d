# Alpha-2 第六十二轮 · 主相机分类、后处理准备与 Web 提交

[研发计划](engine-plan.zh-CN.md) · [发布包汇总](rendering-62/summary.json) · [交替首轮](rendering-62/paired.json) · [反序复测](rendering-62/confirmation.json) · [A/B/C 明细](rendering-62/abc.json) · [诊断对照](rendering-62/diagnostics.json) · [反序诊断](rendering-62/reverse.json) · [阶段计时](rendering-62/phases.json) · [Web 队列实验](rendering-62/web-submissions.json)

**Metal 整帧吞吐提升 21.2%，原生渲染准备还剩约 0.861 ms 差距。** WebGPU 同机复跑的中位数上涨 2.0%，两版范围重叠。两款游戏业务代码改动均为 0 行。

![六次发布包离屏吞吐的分布与 Metal 三种诊断负载的 CPU 成本](rendering-62/frames.png)

## 这次先查哪些源码

[R61](alpha-2-rendering-61.zh-CN.md) 在《星环熔炉》测得表现回放与绘制输入回放之间相差 1.0325 ms。详细帧中，主相机分类约 0.23 ms，带 HUD 的合成约 0.24 ms。Web 发布包上次离屏吞吐中位数下降 2.7%。围绕这三项，先检查同类实现在哪些边界保存或丢弃状态。

| 参考实现 | 可迁移的机制 | Tide3D 中的约束与取舍 |
| --- | --- | --- |
| Bevy 0.20.1 [调度顺序](https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/lib.rs#L326-L368)、[绘制批次缓存](https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/render_phase/mod.rs#L1149-L1197) | 将视图准备、入队、清理、批次与资源写入分阶段，按实体更新批次归属 | TS 可在一帧内多次写同一颜色。把写入通知合并到渲染前，只有最终数值改变才更新对应成员 |
| Filament [视图准备](https://github.com/google/filament/blob/4ba9a34739acd325f3fad13cbd5fde3ca8b33eac/filament/src/details/View.cpp#L782-L959)、[场景缓存](https://github.com/google/filament/blob/4ba9a34739acd325f3fad13cbd5fde3ca8b33eac/filament/src/details/Scene.cpp#L559-L605) | 区分跨视图可共用的数据与当前相机所需的数据，合并可见范围后按需准备 | Rust 裁剪与绕序结果优先。颜色改变不能让已剔除对象重回画面，也不能让它永久退出批次 |
| Filament [命令执行](https://github.com/google/filament/blob/4ba9a34739acd325f3fad13cbd5fde3ca8b33eac/filament/src/RenderPass.cpp#L1125-L1216)、[后处理](https://github.com/google/filament/blob/4ba9a34739acd325f3fad13cbd5fde3ca8b33eac/filament/src/PostProcessManager.cpp#L2554-L2665) | 复用程序和稳定布局，按顺序更新绑定和动态参数 | 任意 uniform getter 可能影响后续绘制。逐绘制写回矩阵，保留运行时取值和自定义方法 |
| Bevy [Wasm 命令完成顺序](https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/renderer/render_context.rs#L97-L114)、[显式提交](https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/renderer/render_context.rs#L292-L308) | 保证顺序的前提下延后提交 | 只合并同一同步作用域内可共用编码器的 Shader 链和最终画布。相机、计算与独立调用仍有各自的提交边界 |

### 四项改动

1. [主相机绘制计划](../packages/three/scene-frame.js) 根据共享颜色反查成员，合并剔除、翻面与颜色差分。稀疏编辑只在变化帧重新分类，成功提交后重新进入持久计划。若历史成员票据完全相同，可沿用资源释放监听。一次涉及超过成员四分之一或超过 256 项的编辑回到完整分类。拒绝提交不发布半成品。
2. [后处理命令](../packages/three/target-commands.js) 在普通紧凑路径且绘制数不超过 16 时按序交给 Rust 准备模型视图与法线矩阵。覆盖方法、动态输出数组或重叠存储回到原路径。Rust [直接填充全屏滤镜常量](../packages/native-js/src/targets_compact.rs)。七个布尔开关限定基础材质源码缓存的上界为 128 种，只保留源码，纹理和 uniform 值仍实时读取。
3. [WebGPU 调度](../packages/three/src/web.rs) 让屏幕合成接续已编码的离屏命令。零尺寸、画布暂不可用或校验失败时仍提交已接受的前缀。固定尺寸且无需重新配置时跳过重复的设备限制查询。C 组的[绘制录制](../packages/three/src/tape.rs) 同步记录边界，防止只加速实验组。
4. [粒子实例准备](../src/simulation/particles.rs) 在 Rust 批量积分、反向压缩存活前缀并生成实例矩阵。原生宿主借用连续输入，批量返回结果，沿用现有 JS 数组与版本。少于 8 个粒子、自定义写入方法或不可用的宿主沿用 JS。随机发射和玩法决策仍在 TS。该项主要影响 A，B 直接应用录制的实例数据，不用它解释 B−C 的变化。

没有添加框架依赖，没有修改游戏或增加平台分支。脚本继续拥有公开 three.js 对象，Rust 独立持有执行索引与批量算法，GPU 资源仍归各自渲染器。

## 测量条件

对照版本为 `c1cecc7`。Apple M4、macOS 27.2.1、QuickJS + Metal 离屏与无头 Chromium 159.0.8154.113 WebGPU。两端使用同一个[游戏入口](../examples/orbit-foundry/main.ts)和[维修输入](../examples/orbit-foundry/repair.json)，seed 42，482 步，固定 60 Hz。640×400 半浮点主色、4× MSAA、阴影、160×100 提亮和横纵模糊，再合成 HUD，每步五次渲染。

普通发布包关闭录制，队列最多三帧在途。先按旧新新旧新旧交替，再交换新旧，分别取六次中位数。CPU 计至提交返回，吞吐从第一帧开始算到最后一次排空，包含等位，排除设备和游戏初始化、录制及读图。没有测显示刷新、窗口交互、移动真机或功耗。

诊断版 A 运行完整玩法，B 应用录制的 7,295 次表现变更并重绘 HUD，C 回放资源及绘制输入，包含编码提交。每组按 ABC、BCA、CAB 排序，每次丢弃 30 帧预热后统计 452 帧的 CPU 均值。B−C 还含表现差分应用、桥接和执行路径差异。阶段计数另取带插桩的 A，不与整帧相加。

## 普通发布包与 Web 回退

| 宿主 | 版本 | CPU P50 / P95 ms | 离屏帧/秒中位数 | 六次范围 |
| --- | --- | ---: | ---: | ---: |
| Metal | R61 | 1.353 / 1.832 | 659.6 | 569–673 |
| Metal | R62 | 1.092 / 1.452 | 799.1 | 744–835 |
| WebGPU | R61 | 0.4 / 0.85 | 887.8 | 853–906 |
| WebGPU | R62 | 0.4 / 0.80 | 905.7 | 847–935 |

Metal 六次新版均超过旧版最高值。WebGPU 六次新版的范围与旧版重叠。Web 新版每次运行平均 CPU 时间的中位数为 0.525 ms，在途帧满时的平均等待为 0.572 ms。Metal 对应为 1.237 和 0.003 ms。前者还受 GPU 与队列进度影响，后者更受 CPU 准备限制。队列等待无法代替 GPU 硬件计时。

### 独立复核 Web 上轮回退

[三个版本再做 18 次交替运行](rendering-62/web-versions.json)，每个版本在每个位置各出现两次，与前面的两版测试分别统计。三个版本的游戏目录相同，校验设备、终帧、检查点、队列深度和绘制量。

| 版本 | 离屏帧/秒中位数 | 六次范围 | CPU 均值的中位数 ms | 平均等位的中位数 ms |
| --- | ---: | ---: | ---: | ---: |
| R60 | 895.9 | 848–911 | 0.521 | 0.573 |
| R61 | 885.4 | 870–907 | 0.539 | 0.587 |
| R62 | 906.6 | 854–926 | 0.521 | 0.569 |

R61 仍略低于 R60，CPU 准备和在途等位都较长。R62 的 CPU 均值回到 R60 附近，吞吐中位数比 R61 高约 2.4%。三版范围重叠，未证明所有机器或每轮都更快。

### 单独改变 Web 提交边界

[同一份 Wasm 的三组实验](rendering-62/web-submissions.json)保持输入、绘制、三角形、检查点和终帧一致，先顺序再倒序。提交数为全程实际调用 GPUQueue.submit 的次数，含固定的一次额外提交。

| 调度方式 | 482 帧提交次数 | 两次离屏帧/秒 |
| --- | ---: | ---: |
| 每次渲染独立提交 | 2,411 | 847.8 / 876.4 |
| 只合并离屏滤镜，画布前提交 | 1,447 | 868.3 / 872.6 |
| 末段滤镜与画布合并 | 965 | 897.1 / 904.1 |

在该负载中，相比只合并滤镜，每帧少一次提交。强制拆分通过诊断包装器在画布前触发刷新，含额外 JS 调用。两次对照能证明实际减少了提交，无法将全部吞吐差异归于这一步，也不能由此确定 R61 当时回退的唯一原因。

## A/B/C 的结果

[六次 CPU 样本与两组阶段计数](rendering-62/abc-matched.json)。每个版本与宿主取两轮共六次预热后均值的中位数。各列独立统计，差值按未舍入值计算。

| 宿主 | 版本 | A 完整游戏 ms | B 表现回放 ms | C 绘制回放 ms | B−C ms |
| --- | --- | ---: | ---: | ---: | ---: |
| Metal | R61 | 1.3707 | 1.1925 | 0.1742 | 1.0184 |
| Metal | R62 | 1.1100 | 1.0348 | 0.1739 | 0.8610 |
| WebGPU | R61 | 0.4104 | 0.3666 | 0.0922 | 0.2745 |
| WebGPU | R62 | 0.3863 | 0.3537 | 0.0984 | 0.2553 |

**原生 B−C 同机缩小约 15.5%，仍有 0.861 ms。** 第一轮旧版 B 受长帧影响，Metal B−C 为 1.2225 → 0.8556 ms，WebGPU 为 0.3843 → 0.2575 ms。交换新旧顺序后，Metal 为 1.0100 → 0.8679 ms，WebGPU 为 0.2652 → 0.2538 ms。保留全部样本，避免把第一轮旧版的高值当作稳定基准。Web CPU 计时粒度约 0.1 ms，C 组略慢。

| Metal 详细 A 组 | R61 两次 | R62 两次 |
| --- | ---: | ---: |
| 主相机 ms | 0.665 / 0.757 | 0.465 / 0.497 |
| 分类 ms | 0.211 / 0.234 | 0.087 / 0.090 |
| 同步 ms | 0.178 / 0.199 | 0.115 / 0.122 |
| 带 HUD 的合成 ms | 0.229 / 0.253 | 0.209 / 0.210 |
| 每帧重查对象 | 10.98 / 10.98 | 2.06 / 2.06 |
| 每帧复用准备结果的批次 | 19.21 / 19.21 | 28.01 / 28.01 |

最大变化来自避免把短暂变色变成后续每帧的固定重查成本。两个版本合成纹理有效载荷均为 1,374,608 B。Rust 每帧复用的行索引 185.56 → 194.06，实际需更新的矩阵行 29.87 → 30.92，处理范围扩大。合成阶段平均约 6 次矩阵准备转移到 Rust。完整 A 组固定步 CPU 中位数 0.163 → 0.106 ms，其中包括粒子更新。上述计数覆盖不同范围，不能把所有下降归给一个模块。

两版 A/B/C 都核对了逐帧绘制与三角形摘要、五次渲染调用及第 1、100、161、201、250、300、410、470、482 帧图像。同端跨版本一致。两轮还比对了业务状态、差分录制、画质、输入、构建和设备身份。

### 还剩哪些工作

[原生逐帧等待的阶段采样](rendering-62/phases.json)中，材质范围检查约 0.090 ms、HUD 放置约 0.072 ms、渲染调用约 0.848 ms。独立桥接采样中每帧约 53.48 次调用，较 R61 记录的 46.94 次增加。新增调用主要来自逐绘制矩阵准备。已计时的 Rust 调用约 0.319 ms，其余 0.843 ms 还包含参数分发、未插桩工作和计时本身。它与 B−C 来自不同实验，不能直接等同。

建议先验证两个方向。对只使用内置数据属性的叠加层，能否在保留动态 getter 执行顺序的前提下合并矩阵提交。对材质范围诊断，能否复用已经验证的对象顺序，同时保留隐藏节点、材质数组替换和首个报错对象的语义。

## 双端游戏回归

[《星环熔炉》](rendering-62/orbit.json) 完成冒险 392 帧、维修 482 帧和超时重开 1,811 帧。三条路线的业务状态、六张终帧 PNG 与 R61 同端一致。跨端冒险和超时重开像素相同，维修仅一个像素差一级。跨端坐标最大差约 3.94×10⁻³¹。可查看相同字节的 [Metal](rendering-59/macos-repair.png) 和 [WebGPU](rendering-59/web-repair.png) 终帧。

[《最后一车灯油》](rendering-62/oil.json) 双端均完成直通、绕路、双桥封闭、战败与恢复通行。直通、绕路分别在第 4,855、8,508 步送达。封闭路线未交货，灯塔保持熄灭。恢复路线逐帧绑定 1,000 个市场实体，共 10,800 帧，在第 4,200 步重开道路，第 8,611 步到站并最终亮灯。两个方向各用四段新进程跨端读档，与连续运行结局相同。18 份存档和 18 张终帧的哈希与 R61 同端一致，九组跨端终帧最大通道差为 1。三帧在途路线的逐帧绘制与三角形摘要、终帧和存档也与 R61 相符。单次在途吞吐为 Metal 868、WebGPU 941 帧/秒。回归与工程检查部分并行，这组数字只作运行记录。

**工程检查**。工作区 `cargo test --locked --workspace --lib` 通过 472 项，另跑 17 项忽略测试通过。启用 `frame-tape` 的 three 桥接库通过 37 项和 4 项 GPU 测试，诊断宿主通过 2 项测试。严格 JS 812 项通过，外部游戏求是之城、OX、Hillclimb 因未配置检出路径跳过。Rust 格式、原生和 Wasm 相关严格 Clippy、`node tools/three/sdk-usage.mjs`、`cargo tide verify alpha-1` 通过。

**窗口状态**。逻辑和 GPU 离屏渲染均已验收。按本轮要求未打开窗口，未评估交互呈现、移动真机或功耗。
## 复现与校验

在各版本独立检出中执行。设置 `THREE_DIR` 指向同一份 three.js r188 源码。R60 为 `a18b13c`，R61 为 `c1cecc7`。诊断和普通构建分开保留，记录宿主、Wasm 与业务包身份。首次构建耗时不计入运行时。下面列出单组命令。

```bash
export THREE_DIR="$HOME/workspace/three.js"
out=target/r62-repro
for host in macos web; do
  node tools/three/reference/execution-abc.mjs "$out/abc" "$host" bloom
  node tools/three/reference/world-profile.mjs "$out/$host-1" "$host" pipeline orbit-foundry 3
  node tools/three/reference/world-profile.mjs "$out/trace-$host" "$host" trace orbit-foundry
done
node tools/three/reference/world-profile.mjs "$out/bridge" macos bridge orbit-foundry
for run in immediate1 split1 grouped1 grouped2 split2 immediate2; do
  TIDE_WEB_QUEUE_PROBE=${run%?} node tools/three/reference/world-profile.mjs "$out/$run" web pipeline orbit-foundry 3
done
node tools/three/reference/pipeline-compare.mjs "$out"/{immediate1,split1,grouped1,grouped2,split2,immediate2}
node tools/three/reference/orbit-replay.mjs "$out/orbit"
node tools/three/reference/oil-replay.mjs "$out/oil" 3
```

- 用 `node tools/three/reference/execution-compare.mjs OLD_ABC NEW_ABC` 检查一轮双端 A/B/C。第二轮调整新旧顺序，用独立的输出目录。按同一版本、宿主与模式汇总两轮共六次预热后的 CPU 均值，再分别取中位数并计算 B−C。
- 普通包按上表顺序交替运行，输出目录按版本、宿主和序号区分。用 `node tools/three/reference/pipeline-compare.mjs DIR1 DIR2 ...` 传入同一宿主各批次目录。工具检查终帧文件哈希、游戏检查点、队列深度、绘制与三角形摘要和排空计时，按引擎、业务包与提交策略分别汇总。
- 队列开关只用于 R62 的实验。三版本 Web 复测不设开关，按 R60/R61/R62 的六种排列各跑一次，核对业务包和引擎身份后按版本取中位数。每一版在每个位置出现两次。
