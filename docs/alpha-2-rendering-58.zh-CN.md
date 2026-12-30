# Alpha-2 第五十八轮 · QuickJS 执行成本和帧流水线

[延迟与构建指纹](rendering-58/paired.json) · [流水线与原生回调](rendering-58/pipeline.json) · [最后一车灯油](rendering-58/oil.json) · [星环熔炉](rendering-58/orbit.json) · [研发计划](engine-plan.zh-CN.md)

> R59 复核发现，R58 的无头驱动绕过了《星环熔炉》的 Bloom。本文中该游戏的数据仅代表直绘。含完整后处理的同画质对照见 [R59](alpha-2-rendering-59.zh-CN.md)。《最后一车灯油》不使用该路径。

**完整任务中，原生吞吐仍低于 Web。** 灯油 10,800 帧任务正反序合计为 Metal 796 帧/秒、WebGPU 877 帧/秒，差约 9.2%。 短片段中，《最后一车灯油》原生在三帧深度超过 Web，《星环熔炉》原生仍落后约 34%。后者在该深度下每帧仅有 0.009 ms 显式等待，CPU 区间均值却有 1.457 ms。继续增加队列深度的收益有限。开发者仍用原有 three.js 风格对象和同一份 TS 入口。两款游戏业务代码均改动 0 行。

## 四项实现

- **原生场景执行**。[Game](../packages/engine/game.js) 在具备完整原生变换树时，一次调用 [Rust 材质预检](../packages/native-js/src/tree/materials.rs)。按公开遍历顺序核对隐藏物体、材质数组和共享材质的粗糙度、金属度与透明度。每个 Game 独立弱登记节点，不跨帧保留 Rust 到 JS 对象的强引用。树失效时丢弃临时诊断，首次渲染、快照、非标准遍历等走原有 JS 检查。仍须线性读取 JS 节点及属性。遍历期间通过公开增删接口改树有回退，在 getter 执行期间直接篡改 children 数组且绕过通知不在保证范围内。
- **回调归因**。[原生绑定探针](../packages/native-js/src/bridge_profile.rs) 在注册时选择是否计时。普通运行保留原始调用路径。开启后，按组记录次数与独占时间，嵌套绑定只计一次。微任务属于同一个回调。参数和返回值转换及绑定触发的 JS getter 计入绑定。每次绑定增加两次时钟读取和计数操作，JSON 在 draw 外生成。独立运行探针，禁止把余项直接称为纯 JS 执行。
- **在途帧**。将原有 [OffscreenFrames](../packages/native-js/src/frames.rs) 接到 [Metal 离屏运行器](../packages/native-js/src/bin/tide-agent.rs)，增加末次提交排空。[WebGPU](../tools/agent/web.mjs) 保留按提交排序的队列完成承诺。满时只等最早的帧，读取最终状态与截图前等待全部提交完成。保持同一条队列，未增加独立 CPU 渲染线程。默认逐帧等待的延迟测量保持独立。在途模式不生成伪造的单帧完成时间。窗口仍由交换链控制节奏。
- **动态场景**。[Rust 提取](../packages/native-js/src/tree/extraction.rs) 对有序候选差异发送插入或删除对。[绘制计划](../packages/three/scene-frame.js) 保留未受影响的连续片段，局部颜色和自发光修改的共享成员退回实时分类。灯光、天空、拓扑或不安全的材质变化执行完整映射或重建。单次上限为旧集合的四分之一且至多 16 处，累积碎片受成员数四分之一、最多 256 的预算约束。候选变化仍需 Rust 比对列表和 JS 数组复制。每帧统计对象直接发布，避免再枚举和复制整份计数。

## 吞吐与延迟分别验收

Apple M4，macOS 27.2.1，Metal 离屏纹理和无头 Chromium 159.0.8154.113 WebGPU，640×400，seed 42，原有画质与阴影。Web 仅在分段诊断时读取浏览器报告的设备厂商。灯油为开场 600 tick，绑定 1,000 个动态实例。熔炉为原始 repair 输入的 482 tick。每步 1/60 秒模拟时间，连续测试无节流。跨宿主用同一游戏包，按宿主核对画面。

### 冻结版 R58 队列深度实验

每组依次跑 1、2、3、3、2、1。单位为每秒完成的离屏帧数，取同深度两次总帧数除以总墙钟时间。含第一帧、队列背压、最后排空，不含创建设备、初始化游戏、截图及报告。包含 CPU 和 GPU 重叠的影响、驱动调度及浏览器完成通知成本。不能据此推断屏幕刷新率、输入响应或功耗。

| 工作负载 | 1 帧 | 2 帧 | 3 帧 | 3 帧 CPU 均值 ms | 3 帧显式等位 ms | 3 帧开帧间隔 P95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 灯油 · Metal | 365 | 741 | 933 | 0.999 | 0.070 | 1.541 |
| 灯油 · WebGPU | 357 | 814 | 848 | 0.332 | 0.839 | 1.750 |
| 熔炉 · Metal | 330 | 641 | 681 | 1.457 | 0.009 | 2.113 |
| 熔炉 · WebGPU | 390 | 886 | 1,025 | 0.426 | 0.539 | 1.400 |

P95 列为两次运行各自 P95 的平均。1 帧与 3 帧使用同一版引擎，差距反映提交策略改变。灯油在双帧深度仍落后，三帧下 Web 等位更多，原生的 CPU 计算本身仍更慢。两次短跑只用于定位，不能把三帧设为所有设备的默认值。

### 短跑结论没有延续到完整任务

灯油完整封桥再通车路线使用实际输入、战斗、追踪、存档和跨区流送，持续模拟并绘制 10,800 帧。与上面的开场负载不同。三帧在途，先 Metal 后 Web，再交换顺序。第二次只重跑流水线部分，复用同一串行基准。两次都检查同端的 12 个状态快照、存档字节与最终 PNG，另核对跨端绘制数和三角形序列。详见 [oil.json](rendering-58/oil.json) 的 pipeline 与 reversePipeline。

| 宿主 | 第一次帧/秒 | 交换顺序帧/秒 | 合计帧/秒 | CPU 均值 ms | 显式等位均值 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Metal | 785.85 | 806.24 | 795.91 | 1.176 | 0.080 |
| WebGPU | 891.18 | 862.73 | 876.73 | 0.290 | 0.846 |

每端累计 21,600 帧除以两次总墙钟时间。原生开场快、完整任务慢，不能推广到全部游戏。模拟的三分钟被加速执行，未做长时间热稳定性测试。

### QuickJS 回调内的时间花在哪

独立原生诊断，每场去掉前 30 帧，以下为同一批帧的均值。仅统计原生 draw 中执行 `__step` 的区间，宿主后续编码、提交与等待另计。

| 场景 | 回调 ms | 绑定次数 | 绑定合计 ms | 其中预检 | 树 | 绘制 | 模拟 | 上传 | 回调余项 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 灯油 | 1.031 | 31.1 | 0.176 | 0.049 | 0.040 | 0.029 | 0.045 | 0.010 | 0.855 |
| 熔炉 | 1.374 | 20.7 | 0.238 | 0.091 | 0.055 | 0.034 | 0 | 0.046 | 1.135 |

绑定合计还包括计划验证、材质、Canvas 和其他绑定。约 83% 在已计绑定之外，含 TS 编译后的 JS、调用分派、GC、探针、回放驱动和未覆盖的工作。熔炉的模拟绑定为零，说明业务更新还可能花在脚本里。直接把每一处循环搬进 Rust 继续访问 JS 堆，仍会保留对象读取成本。更有价值的下一步是按阶段消除重复读取。

### R57 与 R58 逐帧等待

基线取 `2f855de`，两版各自冻结 release 构建、SDK 与游戏包。每个场景的连续对测按 ABBA、BAAB 交替，A 为 R57。表内是四次运行各自分位数的中位数，单位 ms。CPU 从调用前量到提交返回，完成时间还包括等待及通知。这里每帧排空一次，和上表吞吐是不同实验。

| 负载 | CPU P50 | 完成 P50 | 完成 P95 |
| --- | ---: | ---: | ---: |
| 灯油 · Metal | 1.016 → 0.956 | 2.513 → 2.399 | 4.927 → 4.098 |
| 灯油 · WebGPU | 0.400 → 0.400 | 2.300 → 2.250 | 4.250 → 3.900 |
| 熔炉 · Metal | 1.292 → 1.258 | 2.653 → 2.468 | 5.207 → 4.753 |
| 熔炉 · WebGPU | 0.400 → 0.400 | 2.100 → 2.050 | 4.050 → 4.200 |

原生 CPU P50 分别下降 5.9% 与 2.6%。原生回调在各自完成耗时的中间一半帧中，均值从 1.016 降至 0.919 ms、1.383 降至 1.299 ms。远未达到将回调削减四成的设想。时间差包含系统噪声，不能单独归功于某一项补丁。定频 240 帧另跑 Metal 两对、Web 一对，灯油的完成 P95 分别从 10.47 升到 11.77 ms、8.9 升到 9.2 ms。熔炉分别从 11.66 降到 9.55 ms、11.7 降到 8.4 ms。没有验证实际呈现。

独立时间戳构建只覆盖 Metal 主色 Pass。灯油去掉前 30 帧后有效 570 帧，均值 0.961 ms。熔炉有效 452 帧，均值 1.099 ms。其余 Pass 和 Web 硬件时间均不在统计内。

### 增量工作量

根据 [R57 分段记录](rendering-57/paired.json) 与 R58 的同输入 Metal trace 累计。两版均核对每帧绘制次数、三角形序列及最终图像。映射数为返回 JS 的对象引用个数，扫描数只指绘制计划的实时分类路径。

| 负载 | JS 候选映射 | 实时分类 | 计划复用 | 重新捕获成员 | 计划桥接 B |
| --- | ---: | ---: | ---: | ---: | ---: |
| 灯油 | 300 → 101 | 13,590 → 13,590 | 31,738 → 31,738 | 192 → 192 | 236,568 → 236,568 |
| 熔炉 | 3,353 → 222 | 12,210 → 6,238 | 85,609 → 91,581 | 2,865 → 398 | 300,096 → 202,272 |

灯油 39 处候选变化均未增量拼回原绘制计划，映射减少，但新增差分数据 312 B。熔炉 27 处变化中 26 处复用了计划，另有 9 个成员因颜色变化转入实时分类。桥接计数包含显式字节包，不含旧接口返回对象数组的堆成本。R58 熔炉分类阶段的中间一半帧仍需 0.356 ms，Web 为 0.068 ms。由此推断，单纯减少重建次数无法消除稳定帧上的 JS 开销。

## 对照 Bevy 后的判断

Bevy 把同步窗口限制在简短的提取阶段，并可将第 N 帧的渲染与第 N+1 帧的模拟安排在不同线程。[ExtractSchedule](https://docs.rs/bevy/latest/bevy/render/struct.ExtractSchedule.html) · [PipelinedRenderingPlugin](https://docs.rs/bevy/latest/bevy/render/pipelined_rendering/struct.PipelinedRenderingPlugin.html)

Tide3D 的 [World](../crates/tide3d-world/src/lib.rs) 已有实体身份和组件，[Schedule](../crates/tide3d-world/src/jobs.rs) 按系统顺序执行并允许行块并行，[RenderWorld](../src/render_world.rs) 按变换版本更新视图。[Bevy ECS](https://docs.rs/bevy/latest/bevy/ecs/index.html) 可以独立使用，但在现有世界旁边再建一套实体身份会增加同步。即便采用 ECS，也需要针对少量变化保留脏队列。Bevy 的 [Changed 查询说明](https://docs.rs/bevy/latest/bevy/ecs/query/struct.Changed.html)明确指出它仍可能遍历所有匹配实体。

**下一项建议先做对照，再选架构。** 用熔炉的同一段动态输入做三次运行，逐段移除 CPU 工作。保持目标分辨率、相机、材质顺序、阴影、实例数据和提交深度一致。

1. 完整 TS 游戏和当前渲染器。
2. 记录每 tick 的权威状态差分，关闭业务脚本后回放差分，保留原有场景提取。记录和文件读取不计入计时，单列解码成本。
3. 在提取后再记录一份 Rust 可直接消费的有序绘制输入，关闭脚本与场景遍历，沿用相同的 Render World 和 wgpu 提交路径。核对逐帧绘制数、三角形和多个关键帧像素。冻结单帧只能作为额外下界，无法替代动态回放或玩法测试。

若 1 到 2 的降幅最大，优先把高频行为交给现有 Rust 系统。若 2 到 3 的降幅最大，优先压缩提取阶段、让 Rust 持有批次和对象依赖。若 3 仍慢，检查编码、提交中的隐式阻塞和 GPU 时间，再评估独立线程。显式等待低不代表驱动不会在提交时阻塞。只有观察到独立系统竞争 CPU 预算时才值得在隔离实验中比较 ECS 调度。Bevy Native 可以作为外部架构参照，无法隔离单独一种语言的成本。

普通 TS 对象保持写后即读。显式求世界矩阵、拾取和换父须能看到相关修改。Rust 模拟持有的对象读取最近完成的固定步，控制指令进入约定的下一个固定步。渲染视图不反写逻辑，不为并行每帧克隆世界。本轮没有新增 Bevy 依赖、引入第二套 TS 接口或偏离 RFC v1。

## 回归结果

- 灯油直通、绕行、封死、战败、重新通车均通过。三条送达路线分别在 tick 4,855、8,508、8,611 到站。重新通车每步绘制，其他路线及交替进程存读档每 30 步抽绘一次。双端重开通过。两种宿主交替读档恢复与连续执行的最终存档哈希一致，追踪坐标最大偏差 3.56 × 10⁻¹⁵ 以内。
- 熔炉两条通关路线及超时重开逐步绘制 392、482、1,811 帧。两款游戏共 24 张结算或分段截图的同端 PNG 与 R57 逐字节一致。跨端比较每对最多一个像素的一个通道相差一级。未打开窗口或测真机。
- Rust 工作区库测试 455 项通过，另外显式执行 17 项忽略测试和 2 项时间戳测试，均通过。严格 JS 测试 774 项通过，求是之城、OX 和 Hillclimb 三项外部工程测试按配置跳过。格式、严格 Clippy、SDK 用量和 Alpha-1 验收通过。

## 复跑

在仓库根目录按[宿主说明](../tools/three/native/README.md)准备依赖。各次写入独立目录。下面的命令只使用无头浏览器及离屏纹理。

```sh
node tools/three/reference/world-pipeline.mjs target/r58/pipeline
node tools/three/reference/world-pipeline.mjs target/r58/pipeline --verify
node tools/three/reference/world-profile.mjs target/r58/serial macos continuous last-oil
node tools/three/reference/world-profile.mjs target/r58/bridge macos bridge orbit-foundry
node tools/three/reference/world-profile.mjs target/r58/depth2 web pipeline orbit-foundry 2
node tools/three/reference/world-profile.mjs target/r58/paced macos paced last-oil
TIDE_GPU_TIMESTAMPS=1 node tools/three/reference/world-profile.mjs target/r58/gpu macos trace last-oil
node tools/three/reference/orbit-replay.mjs target/r58/orbit
node tools/three/reference/oil-replay.mjs target/r58/oil 3
node tools/three/reference/oil-replay.mjs target/r58/oil-reversed 3 reverse
cargo test --locked --workspace --lib
cargo test --locked -p tide3d -p tide3d-js -p tide3d-three --lib -- --ignored --test-threads=1
cargo test --locked -p tide3d-js --bin tide-agent --features diagnostic-timestamps -- --include-ignored --test-threads=1
TIDE_DETAIL_GPU=1 TIDE_ATMOSPHERE_GPU=1 TIDE_SCATTER_GPU=1 TIDE_PREFAB_GPU=1 TIDE_OVERLAY_GPU=1 node --unhandled-rejections=strict --test --test-concurrency=2 $(git ls-files '*.test.mjs') packages/engine/test.mjs
node tools/three/sdk-usage.mjs
cargo tide verify alpha-1
```

`world-pipeline.mjs` 重跑两个宿主的串行诊断、三档队列和原生绑定分析。`--verify` 离线检查已有记录和图片哈希。本次沿用同一冻结构建的 B12、B13 分段记录作为串行基准，绑定探针单独运行。历史版 A 的对照使用 R57 自带的连续和定频工具。完整剧情额外回放和单元测试有部分时间重叠，长流程主要检查正确性。
