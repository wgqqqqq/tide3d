# Alpha-2 第五十九轮 · 把脚本、场景提取和绘制分开测量

[三组对照原始数据](rendering-59/abc.json) · [普通发布包](rendering-59/paired.json) · [熔炉路线](rendering-59/orbit.json) · [灯油回归](rendering-59/oil.json) · [Bevy 源码对照](bevy-execution-59.zh-CN.md) · [研发计划](engine-plan.zh-CN.md)

**《星环熔炉》的主要 CPU 差距出现在从场景对象到绘制输入的准备过程。** 只跳过游戏逻辑，macOS 仍需每帧约 2.1 ms。保留 GPU 负载、直接消费准备好的动态绘制输入，CPU 区间约 0.23 ms。差额包含变换与可见性、材质分类、JS 调用和参数转换、宿主准备及回放方式差异。不能全部归到 QuickJS 解释器，也不能把回放吞吐当成能玩的游戏帧率。

## 先修正画质基线

原版游戏在 [入口](../examples/orbit-foundry/main.ts) 配置 Bloom。R58 无头运行时创建了临时 renderer，未绑定到 Game，绕过了 [Game.render](../packages/engine/game.js) 对后处理的选择。R58 的熔炉数据适用于直绘。现在[无头驱动](../tools/agent/driver.js)按游戏配置绑定渲染器。一次游戏步允许多次渲染，汇总绘制和三角形计数，单独保留最后一次相机统计。带后处理的游戏在初始化时创建抗锯齿渲染器。若首个效果在渲染器创建后才加入，会沿用创建时的采样设置。

主对照每步依次绘制 640×400 半浮点世界与阴影、160×100 提亮、水平模糊、垂直模糊和全尺寸合成与 HUD。世界目标四倍多采样，两个中间目标按 a、b、a 顺序使用。五次 SDK 渲染不等同于五次 GPU render pass。单独保留直绘对照，不跨档计算提速。

## A/B/C 如何隔离开销

Apple M4，macOS 27.2.1。Metal 离屏纹理、无头 Chromium 159.0.8154.113 WebGPU。相同 TS 包、seed 42、每步 1/60 秒，使用原始 [repair.json](../examples/orbit-foundry/repair.json) 共 482 帧。队列深度 3，连续提交，不限帧。CPU 从开始处理一帧到该帧提交返回，不含等位。吞吐从首帧开始到最后排空，含在途上限等待，排除设备与游戏初始化、录制、截图和输出报告。Web CPU 计时粒度约 0.1 ms，短区间尤其要看分布。无窗口，不反映显示刷新率、输入延迟、能耗或手机表现。

| 组别 | 计时范围 | 可验证的内容 |
| --- | --- | --- |
| A | 事件、游戏步、完整 SDK 和宿主渲染 | 唯一执行实时玩法的计时组 |
| B | 同一初始化场景写入表现差分，再走完整 SDK 和宿主 | 关掉业务步后还要花多久，应用差分仍计时 |
| C | Rust 重新应用录制的资源、批次、相机和各次 Shader 输入，编码并提交 | 同一渲染器在获得准备好的绘制输入后的开销 |

[B 录制](../tools/agent/state-tape.js)只适用于拓扑和资源绑定稳定的场景。记录 7,295 处属性变化，GamePanel 重绘 123 次，另有 315 次绘制指令未改变像素。两端各自录制约 3.54 MB，计时前解码，原生和浏览器的浮点表示可能不同。该格式不能用于存档或恢复游戏。A 与 B 的差值要考虑 B 仍需应用补丁。

[C 录制](../packages/three/src/tape.rs)由可选的 `frame-tape` 特性编译，顺序捕获普通网格、实例补丁、资源上传与释放、相机参数和多次离屏绘制。每次回放以新建的 Bridge 与 Targets 开始，不读取游戏画面缓存。Metal 合并相邻离屏 Shader 提交，Web 逐次提交。Web 回放在离屏操作前取得画布纹理，实时路径在最终合成时获取。录制与回放共用设备，原场景仍驻留，驱动缓存和 Wasm 可能已预热。一次只录一个渲染器，拒绝多次最终输出及未支持的混合层、部分高级纹理和自主计算等操作。这个工具不进入普通构建，也不提供新的创作 API。

独立校验每帧绘制次数、输入三角形、SDK 渲染次数，以及同端第 1、100、161、201、250、300、410、470、482 帧的 PNG 和最终截图。C 自己统计相机和 Shader 工作量，录制源的业务与脚本时间另存。读回过程会同步 GPU，校验运行排除在性能表外。两端各组脚本输入一致，跨端另用游戏检查点和 RGB 误差验证。

## TS 和 Rust 分工

- TS 保留对象、材质、事件和玩法的写入权。路径选择只需找到一个符合条件的可见对象。[选择器](../packages/three/targets.js)找到后停止检查，下一次绘制重新确认可见性、覆盖材质和采样输入。
- [SceneSync](../packages/three/scene.js)为稳定的普通颜色目标保留最近一次成员计划。成功的纯 Shader Pass 有独立的资源与命令表，允许相机成员跨过这些 Pass。每帧仍提交相机、阴影、调色板和实时参数。只复用有守卫的普通成员。透明、特殊输出、逐绘制观察回调与不满足条件的输入保留实时处理。
- [Rust 变换树](../packages/native-js/src/tree/frame.rs)保留成员布局，按当前视锥和阴影平面验证可见性、朝向和变换，稀疏变化返回索引。目标、相机、拓扑或输入失效时重新验证。销毁、切回画布和提交失败不得沿用失效的成员。单测还覆盖目标释放发生在绘制中途。Web 本轮无该原生树，继续原有分类路径。
- 保持 RFC v1 的单一写入方。借鉴 [Bevy 的提取阶段](https://docs.rs/bevy/latest/bevy/render/struct.ExtractSchedule.html)，缩小跨阶段传输。未引入 Bevy 依赖、另一份 ECS 世界或独立渲染线程。两款游戏业务代码与开发者 API 改动均为零。

## 归因数据

诊断构建使用同一份 Rust 和 Wasm 二进制。基线取 `46efe03` 的 SDK 主色和路径选择实现，两个版本使用同一份修正后的回放工具。分别按 ABC、BCA、CAB 运行。表格为每次剔除前 30 帧后 452 帧的 CPU 均值，再取三次的中位数。单位为 ms，首帧和含排空吞吐另见 [JSON](rendering-59/abc.json)。

| 宿主与 SDK | A 完整 | B 属性回放 | C Rust 绘制回放 | A 业务步 | B 补丁写入 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Metal 基线 | 2.484 | 2.095 | 0.225 | 0.266 | 0.038 |
| Metal R59 | 1.856 | 1.594 | 0.220 | 0.277 | 0.037 |
| WebGPU 基线 | 0.468 | 0.431 | 0.132 | 0.041 | 0.009 |
| WebGPU R59 | 0.491 | 0.500 | 0.126 | 0.045 | 0.011 |

- **为何先改相机提取**。基线 Metal B 与 C 相差约 1.87 ms。直绘单次对照 B 和 C 分别为 1.047 和 0.101 ms，差距约 0.95 ms。开启后处理时，场景本身也丢失了原生增量计划。直接减少模糊采样无法解决主色重复分类。
- **实际改进**。独立的相机计数运行中，Metal 每帧重新分类的对象均值从 202.74 降到 10.98，复用 191.76。分类时间从 0.744 降到 0.286 ms，视图准备与可见性判断从 0.250 降到 0.117 ms。收集与计划检查从 0.017 增至 0.041 ms。稳定帧验证包为 384 B 的相机、阴影平面，仅对应成员验证。仍有动态输入、视图参数、材质、粒子和 HUD 数据传输。诊断 run 的各阶段不与主计时相加。
- **仍有差距**。原生 B 与 C 仍相差约 1.37 ms。B 初始化解码中位数约 41.4 ms，Web 约 6.4 ms，两者均在计时外。Web 的 A 和 B 非常接近，不能据两组中位数的微小倒挂推断移除业务会变慢。C 只能证明准备好的绘制命令在同设备上可以较快地执行，并没有把任意 TS 编译成 Rust。

## 关闭诊断后的真实游戏

原生与 Web 的常规构建均未启用 `frame-tape`。使用 [world-profile.mjs](../tools/three/reference/world-profile.mjs) 的 pipeline 模式。基线使用 R58 引擎及本轮修正后的驱动，新旧各三次，顺序为旧、新、新、旧、新、旧。各列取三次测值的中位数，CPU 包含首帧。帧率为 482 帧除以完整提交及排空时间。新旧同端最终 PNG、游戏状态、逐帧绘制数与三角形数相同。

| 宿主 | CPU P50 ms | CPU P95 ms | 完整离屏帧/秒 | 变化 |
| --- | ---: | ---: | ---: | ---: |
| QuickJS + Metal | 2.114 → 1.671 | 3.240 → 2.531 | 422.0 → 523.0 | +23.9% |
| Chromium WebGPU | 0.500 → 0.500 | 0.900 → 0.900 | 820.7 → 784.8 | −4.4% |

Metal 三次吞吐范围从 399–431 提高到 522–525。Web 为 803–827 与 784–819，两组有重叠。Web 平均每帧等待空位的三次中位数从 0.586 增至 0.630 ms，CPU 均值的中位数从 0.621 变为 0.616 ms。数据能定位到等待区间，没有区分 GPU 完成、驱动调度和浏览器回调。保留 Web 回退记录。原生完整游戏仍比 Web 慢约三分之一。下轮应分开测量各次后处理的准备和同步，再决定是否将稳定的命令表移交 Rust 持有。

[逐帧等待的独立探针](rendering-59/phases.json)核对了相同输入与最终画面。原生和 Web 的渲染区间均值分别为 1.488 和 0.389 ms。另开原生绑定计时后，平均每帧 48.54 次绑定调用合计 0.374 ms，其中视图成员验证仅 0.010 ms。回调余量 1.491 ms 还含 JS 执行、分派、未覆盖路径和 GC。单独优化 Rust 的成员验证难以弥补当前差距。

## 游戏回归

**《星环熔炉》**。双端分别执行冒险路线 392 帧、维修路线 482 帧和超时重开 1,811 帧。每帧检查五次 SDK 渲染，首末相机采样数为四。三条路线的业务状态与 R58 一致，跨端非整数坐标最大差值约 3.94×10⁻³¹。冒险与超时末帧 RGB 完全相同，维修末帧仅一个像素的一个通道相差一级。以下是第 482 帧原始输出。

| Metal 直绘对照 | Metal 完整画质 | WebGPU 完整画质 |
| --- | --- | --- |
| ![直绘](rendering-59/macos-direct.png) | ![Metal](rendering-59/macos-repair.png) | ![WebGPU](rendering-59/web-repair.png) |

**《最后一车灯油》**。两端各验证直通、绕路、全封、战败、重开道路和四段跨进程恢复。直达与绕路到达步分别为 4,855 和 8,508。第 4,200 步重开道路后，第 8,611 步完成送达，最终灯亮。全封未交付，战败和重启正常。两个方向轮换宿主恢复，最终存档一致。18 份同端输出的 PNG 与存档哈希均与 R58 对上。跨端 9 组截图 RGB 通道最大差值 1。

重开道路路线对 1,000 个动态实例逐步绘制 10,800 帧，其他分支及恢复片段每 30 步绘制一次。串行回归与部分测试构建并行，只用于正确性。独立三帧在途的完整重开道路任务各跑一次，Metal 为 806.3 帧/秒，WebGPU 为 890.4 帧/秒，含排空。与串行运行的检查点、存档和最终画面相同，两个宿主逐帧绘制与三角形序列一致。该游戏使用直绘，不能据此推断后处理优化收益。

## 复现和检查

仓库根目录准备匹配的 three.js r188 及仓库的 Web 构建依赖。下列渲染均使用离屏设备。工具的 `headless: false` 在内部表示执行绘制，Chromium 以无头模式启动，Metal 不创建窗口。

```sh
export THREE_DIR="$HOME/workspace/three.js"
for host in macos web
do
  node tools/three/reference/execution-abc.mjs target/r59/abc "$host" bloom
  node tools/three/reference/execution-abc.mjs target/r59/abc "$host" direct
  node tools/three/reference/world-profile.mjs "target/r59/trace-$host" "$host" trace orbit-foundry
  node tools/three/reference/world-profile.mjs "target/r59/production-$host" "$host" pipeline orbit-foundry 3
done
node tools/three/reference/world-profile.mjs target/r59/bridge-macos macos bridge orbit-foundry
node tools/three/reference/orbit-replay.mjs target/r59/orbit
node tools/three/reference/oil-replay.mjs target/r59/oil 3
cargo test --locked --workspace --lib
cargo test --locked -p tide3d-three --features frame-tape --lib
node --unhandled-rejections=strict --test --test-concurrency=2 $(git ls-files '*.test.mjs') packages/engine/test.mjs
node tools/three/sdk-usage.mjs
cargo tide verify alpha-1
```

复测旧版时，另取一份 R59 工作树，仅把 `packages/three/index.js`、`scene.js`、`targets.js` 恢复到 `46efe03` 进行诊断对照。普通发布包对照则使用 `46efe03`，只带入修正后的 `tools/agent/driver.js`。实测提前构建两端 release 并锁定文件哈希。诊断和普通构建分开，运行前核对引擎源码与二进制。每次使用同一 SDK 的两个宿主核对包哈希。详细记录的 `engineId` 覆盖 Rust 与宿主工具，`buildId` 覆盖 SDK 和游戏。

**工程检查**。工作区 Rust 库 455 项通过，另显式运行 17 项忽略测试。开启 `frame-tape` 后该桥接库 30 项普通测试和 4 项 GPU 测试通过，另通过 2 项时间戳测试。严格 JS 783 项通过，求是之城、OX、Hillclimb 三项外部项目按配置跳过。格式、原生及 Wasm 诊断构建的严格 Clippy、SDK 用量与 Alpha-1 验收通过。没有开窗口、启动模拟器或测量真机功耗。
