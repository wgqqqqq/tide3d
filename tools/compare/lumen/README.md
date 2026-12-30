# LUMEN 与风鳞同场景性能对照

[R49 归因与连续回放](../../../docs/alpha-2-rendering-49.zh-CN.md) · [R48 批量变换与几何复用](../../../docs/alpha-2-rendering-48.zh-CN.md) · [R47 切换与动态实例](../../../docs/alpha-2-rendering-47.zh-CN.md) · [R46 三路实测与瓶颈分析](../../../docs/alpha-2-rendering-46.zh-CN.md) · [场景源码与创作说明](../../../examples/lumen/README.md) · [原生离屏入口](../../../packages/native-js/examples/offscreen-throughput.rs)

面向 macOS 的开发工具。三个宿主直接引用同一份 `createReel` 或 `createKinetic`，相同帧序列、1920 × 1080、默认单采样。three.js r188 使用 WebGL 2，Tide3D 在 Chrome 使用 Wasm + WebGPU，在 macOS 使用 QuickJS + Metal。前两幕主要测试全屏 GLSL，第三幕测试引擎的几何和材质路径。独立的[风鳞](../../../examples/kinetic/README.md)测试动态批次。

## 复跑

从仓库根目录执行。先按[宿主说明](../../three/native/README.md)安装依赖，准备固定版本 three.js 和支持硬件加速的 Chrome。可用 `THREE_DIR` 指向本地 r188 检出目录。整个流程无需创建可见窗口。

```sh
node tools/three/build.mjs
cargo build --locked --release -p tide3d-js --example offscreen-throughput
mkdir -p target/lumen-perf
clang -O2 -framework CoreFoundation -lIOReport tools/compare/lumen/energy.c -o target/lumen-perf/energy
node --test tools/compare/lumen/*.test.mjs examples/kinetic/*.test.mjs
node tools/compare/lumen/lifecycle.mjs
node tools/compare/lumen/transforms.mjs
node tools/compare/lumen/measure.mjs
node tools/compare/lumen/report.mjs
node tools/compare/lumen/check.mjs
node tools/compare/lumen/summary.mjs
```

打开离线文件 `target/lumen-perf/Compare.html` 可实时切换两个浏览器渲染器，查看三路实测。`Frames.html` 在一个独立页面中内嵌十二张实测 PNG，可在原版与 WebGPU 或 Metal 之间拖动分隔线，双击居中。完成巡港回放后会有额外的风灯群岛标签，左右固定 WebGPU 与 Metal，可切换第 230 和 540 步的原始截图。保存的测量数据在 `results.json`，汇总在 `summary.json`。`summary.mjs` 生成同场景对比海报和 CSV 表格。每个宿主为每幕输出一张同帧图。只有测量脚本需要 IOReport，报告查看器不会读取设备能耗。

## 衡量内容

1. **画面**。在日冕 3.65 秒、隧道 0.64 秒、虹彩 3.12 秒、风鳞 1.25 秒各取一帧。用解码 RGB 计算 MAE，以及任一通道偏差大于 16 的像素占比。读回和 PNG 编码在计时之外。此检查只代表抽查帧。
2. **串行完成速度**。每轮预热 48 帧后，第一轮的定频测试和空闲观察结束后再单独计时 480 帧。WebGL 用 `fenceSync` 加 `flush`，跨浏览器任务检查状态。WebGPU 等待 `queue.onSubmittedWorkDone()`，Metal 用 `device.poll`。每帧等前一帧完成，包含驱动、JS 和等待开销。两种浏览器同步方式本身有开销差异。不可把该值解释为 GPU 硬件时间或窗口显示帧率。
3. **60 Hz 节奏与能耗**。单路单幕独立运行 480 帧，时间参数为帧序号除以 60。网页按无头浏览器动画回调驱动，原生按单调时钟定时。WebGL 在每帧用 `fenceSync` 和 `flush` 提交，避免脱离合成器的画布积压多帧工作。三端都最多保留两个待确认的帧。提交第三帧前只等最旧一帧，结束时排空队列，按总帧数除以从第一帧开始到最后一帧完成的时长计算有效 FPS。首尾边界可能略高于 60。记录相邻开始时间间隔超过 25 ms 的次数。两轮轮换并反转宿主顺序，每次在前后各观察约 2 秒空闲基线。空闲仅指样例停止绘制。
4. **功耗**。直接取得系统 `Energy Model` 中 `GPU Energy [nJ]` 差值，按采样总时长与总帧数换算瓦和毫焦每帧。采样窗口包含主控与宿主通信，原始数据可核对窗口与帧循环时长。显示原始功耗，空闲数值只供判断干扰。全机 GPU 包含其他应用和桌面活动。不能外推整机、CPU、移动端续航或应用独占能耗。测试启动前若 CPU 忙碌率超过 83%，先短暂推迟采样，连续三次仍然繁忙则记录带负载样本并在日志中标明。`before`、`paced`、`after` 里的 `cpuBusy` 反映同期系统负荷。零能耗计数器不能当成零功耗。IOReport 是系统私有接口，只编译为独立本地工具，通道或单位不匹配时终止。接口签名参考 [macmon 的 IOReport 绑定](https://github.com/vladkens/macmon/blob/main/src/sources.rs)。
5. **交互查看**。按 A 切换两个浏览器后端，空格暂停后可以检查同一视角。播放期间只绘制选中的宿主，右侧滚动显示最近两秒的浏览器动画回调帧率和帧间隔。下方的三路记录固定为报告生成时的实测。实时查看包含页面合成与显示器刷新限制，与离屏测试条件不同。

## 动态变换对照

`transforms.mjs` 让同一个 Tide3D 构建在 JS 循环与 `TransformBatch` 之间轮换。每端四组正反交替，各预热 40 帧再逐帧等队列完成 120 帧。记录每组端到端 FPS、更新、同步和提交时间、跨语言数组字节与设备实例写入。原生逐组检查末帧 RGBA 完全一致，稳态不重新分配实例主缓冲。Web 和原生都检查 5,000 个动态实例的实际写入量。看板显示四组中位数，功耗与三端正式成绩另采。原版 three.js 用逐实例 JS 算法。当前 Tide3D 的两个宿主都能执行同一套 Rust 表达式。R49 的 Rust 路径还会合并兼容绘制，因此总收益包含两部分。传入 R48 快照时，额外测量旧版的独立 Rust 批次。波形与构图在样例内定义。

## 首次进入与重返

`lifecycle.mjs` 用同一渲染器连续轮换四个场景，每个场景停留 16 帧，绕行四圈。每次新建页面或原生进程时轮换起点，共跑四轮，每场景每宿主有 4 个首次进入样本和 12 个重返样本。驱动缓存不清空。前三幕以取图时间固定画面，第四幕按 60 Hz 连续更新 16 帧。重返统计用第 2 至第 4 圈每幕第一帧的中位数，超时按完成时长大于 1000/60 ms 计。其他帧先按每幕取中位，再跨重返取中位。

- `visits.json` 记录每次进入及随后的 15 帧统计。`firstMs` 从绘制开始计至本帧队列完成，排除上帧统计和读回。首次进入可能发生在同一进程已绘制过其他场景之后，不包含创建宿主、加载脚本和场景构造。
- `submitMs` 包括逻辑、场景同步、编码与提交。浏览器串行路径把 fence 计入完成阶段。`updateMedianMs` 在应用开始更新与调用最外层 `renderer.render()` 之间取样，包含相机和属性更新。原生 `stepMs` 还包括同步桥调用。上述时间存在嵌套，不能直接相加。GPU 硬件时间戳未采集。
- `switch.json` 提供分场景汇总。`TIDE_FRAME_DIAGNOSTICS` 只在切换和批量变换诊断中打开，原生宿主逐帧提供光栅和实例管线创建数、透射分配及环境缓存统计。Web 核对重绑次数。动态实例数、重返后无重复创建和上传由脚本断言。功耗采样不打开诊断。
- 自动化断言检查工作量与资源行为。耗时与能耗观察不作为跨机器的硬阈值。看板上的 † 标出至少一轮定频测量期间 CPU 忙碌率达到 83% 的行。‡ 标出至少一次前后空闲 GPU 读数为零或不低于同轮运行功耗的行。`energy.json` 保存逐次原始读数。

### 与 6ee4734 同机复测

基线目录要同时包含旧 Web SDK、旧 JS 绑定和旧原生宿主。基线的 `packages/three` 源码与 `tools/three/native/binding.js` 放在同一个 `three` 子目录。构建旧版时可在独立检出目录运行本页两条构建命令，设置 `THREE_DIR` 指向 r188，再从当前仓库运行下面的命令。此处的 `OLD` 指向旧版仓库。

```sh
out=target/lumen-perf
pre="$out/before"
mkdir -p "$pre/three"
cp "$OLD/target/release/examples/offscreen-throughput" "$pre/"
cp -R "$OLD/target/tide3d-three" "$pre/"
cp "$OLD"/packages/three/*.js "$OLD/tools/three/native/binding.js" "$pre/three/"
cp docs/rendering-48/summary.json "$out/baseline.json"
git -C "$OLD" rev-parse HEAD > "$pre/revision.txt"
node tools/compare/lumen/lifecycle.mjs "$out" "$pre"
node tools/compare/lumen/transforms.mjs "$out" "$pre"
node tools/compare/lumen/parity.mjs target/lumen-parity "$pre/offscreen-throughput" "$pre/tide3d-three" "$pre/three"
```

将这些命令放在能耗实测之前，替换上文不带参数的 `lifecycle.mjs`。宿主顺序逐轮反转。基线切换数据为本轮复跑。旧版的定频与能耗取自上轮归档，负载不同。每幕分别对照 0 秒、指定取图时间和 6.7 秒。指定时间额外检查经过其他三幕后返回的首帧。

## 版本对照和画质复核

把上一轮的 `summary.json` 作为 `baseline.json` 放在测量输出目录，重新生成报告即可切换前后两轮的表格。切换不影响实时画布。上轮若没有 `maxInFlight`，定频测试只在结尾统一等待。系统负载、队列策略和浏览器版本应与结果一起解读。

如需隔离优化贡献，在不同的 Cargo 输出目录构建各版本的 release 二进制，保留旧的 `target/tide3d-three`。基线引擎对应 `126e4ae`，`e9a538d` 为相同引擎补上离屏测量入口。以下命令使用同一份场景代码，旧原生构建需支持相同的 JS 桥协议。

```sh
node tools/compare/lumen/stages.mjs target/lumen-stages \
  before="$OLD_BIN" after=target/release/examples/offscreen-throughput
node tools/compare/lumen/parity.mjs target/lumen-parity "$OLD_BIN" "$OLD_SDK"
```

- `stages.mjs` 接受两个或更多 `名称=可执行文件`。固定第三幕 3.12 秒，同一份打包脚本输入每个构建。每条路径预热 12 帧并取图。四轮正反交替，每次切换前预热 4 帧，记录 40 帧串行完成时间以及相对首个构建的 RGB 偏差。独立于正式能耗测试。
- `parity.mjs` 在每一幕的开头、指定取图时间与第 6.7 秒采图。每张画面同时记录新旧版本对原版的 MAE 以及新旧之间的直接差异。

## 离屏积压诊断

`node tools/compare/lumen/queue.mjs` 在相同 release 宿主循环播放第三幕，按不限制、上限两帧、上限两帧、不限制的顺序各提交 480 帧。全过程不定频，每组结尾等待完成。对比 `queue.json` 中从最后一帧开始到队列排空的时间、总完成时间与等待上限。`peakTracked` 计数的是尚未确认的提交句柄，关闭跟踪时该值为 0，无法由它推断 GPU 执行中的真实帧数。此实验单独进行，避免干扰功耗采样。

## 原生材质诊断

完成正式测试后可单独运行 `node tools/compare/lumen/probe.mjs`。固定第三幕 3.12 秒的相机、姿态和薄膜参数。对每个变体先预热 10 帧，再采 28 帧，逐帧等 GPU 完成。结果保存到 `probe.json`。首尾均为同一完整设置，其他变体分别关闭色散、透射、玻璃珠、雕塑、薄膜、环境光或改用基础材质，并单独检查背景与前景。关闭透射也会改变相关渲染阶段，隐藏物体会改变覆盖和遮挡，耗时差不能直接当作单个着色函数的耗时。这些变体会改变画质，全部排除在三路正式对照之外。

## 分阶段诊断和第二负载

在仓库根目录运行。诊断二进制和默认二进制分开放置，按顺序测量。先执行下列命令，再执行上文正式的能耗采集与报告生成。所有样本需要来自同一提交。看板将拒绝混合不同版本的结果。

```sh
out=target/lumen-perf
mkdir -p "$out"
cargo build --locked --release -p tide3d-js --example offscreen-throughput --features diagnostic-timestamps
cp target/release/examples/offscreen-throughput "$out/timed-bin"
cargo build --locked --release -p tide3d-js --example offscreen-throughput --bin tide-js --bin tide-agent
node tools/three/reference/transform-picking.mjs
node tools/compare/lumen/attribution.mjs "$out" native,web,three 2 "$out/timed-bin"
node tools/compare/lumen/cadence.mjs "$out"
node tools/three/reference/beacon-replay.mjs "$out/beacon"
# 可在正式采样结束后、生成报告前追加同版本复测
node tools/three/reference/beacon-replay.mjs "$out/beacon-repeat"
```

- `attribution.json` 按相反顺序重复各项，预热 24 帧后采 72 帧。control 用原动态姿态，ordered 用相同非零渲染顺序保留网格边界，paused 固定姿态，small 减半相机 zoom，basic 去掉物理着色。固定布局使用一次 JS 变换，再分别控制材质数和批次数。只有 control 同时测量一帧和两帧在途。两帧只报告吞吐。变体均不计入正式跑分。
- 主色 Pass GPU 时间需要构建特性及运行时环境变量 `TIDE_GPU_TIMESTAMPS=1`，由诊断脚本开启。只采匹配目标的唯一索引主色 Pass，计时结束后一次回读。时间戳缺失、歧义或设备不支持时为空。提交、等待和 GPU 时间可能重叠。
- `cadence.json` 记录第三、四幕 60 Hz 两帧在途的相邻启动间隔。超过 25 ms 的每次事件分别列出前帧编码与提交、本帧实际睡眠、超睡、迟到与限流等待。迟到可能来自前帧超时，不能逐项相加。
- `beacon/summary.json` 使用同一游戏包、输入序列和固定步，WebGPU 与 Metal 各渲染 540 帧。独立校验任务状态、关键攻击和领奖。逐帧等待完成，不直接与 1080p 两帧在途的定频数据比较。见[回放工具](../../../docs/runner.md)。
