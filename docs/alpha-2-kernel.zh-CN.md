# Alpha-2 第三十二轮 · 可复用 GPU 计算与《掌上城市》

[研发计划](engine-plan.zh-CN.md) · [通用计算 API](../packages/engine/GPU-KERNEL.md) · [路网组件](../packages/engine/GPU-NETWORK.md) · [NSH 复核环境](../examples/nsh-city/README.md)

## 哪一层应该通用

three.js r188 的[粒子](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_compute_particles.html#L74-L76)把坐标、速度、颜色分别放入可共享的数据列。[鸟群](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_compute_birds.html#L479-L482)先算速度，再算位置，然后绘制。群集规则由示例提供。[渲染器](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/src/renderers/common/Renderer.js#L3412)只需要认识计算节点和调度参数。

Tide3D 将这条边界落在三层。

| 层 | 能力 | 本轮可核验的使用方 |
| --- | --- | --- |
| Rust / wgpu | [InstanceKernel](../src/instance_kernel.rs) 持久状态、参数更新、报告和可选实例输出。[BatchRenderer](../src/driven.rs) 复用可写实例缓冲、使可见性失效，支持切回 CPU 更新 | Rust [Metal 测试](../tests/planar_stream/resident.rs) |
| 创作接口 | [GpuKernel](../packages/engine/gpu-kernel.js) 独立运行或绑定现有 InstancedMesh。QuickJS 与浏览器共用 API | [传感器](../tools/three/reference/city/kernel-web.mjs)、[星群](../examples/instance-kernel/main.ts) |
| 可选组件 | Rust 路由表与 [WGSL 队列规则](../packages/engine/kernels/lanes.js)。渲染器无车辆概念 | 通道运输、《掌上城市》 |

`renderer.compute(kernel, steps)` 的第二个参数为固定步数，工作组数属于内核。完整自定义逻辑使用 WGSL，简单平移只写 `update`。此接口与 three.js 的 TSL、`compute(nodes, dispatchSize)` 不兼容。当前固定一维调度、固定组 0、每个内核独占状态。多任务共享存储、跨任务依赖和通用空间邻域仍待实现。下一项验收是速度和位置两个内核共用同一份数据，绘制直接消费结果，无 CPU 中转。

## 交通模拟与数据移动

1. 启动时，Rust 求路表，TS 打包拓扑、种子和控制表。一个 128 线程工作组持有一个区域。每区 1–128 个移动体、最多 128 个节点和 256 条双向边。区域复用拓扑，彼此没有车辆交换。《掌上城市》用 100 或 1,000 个区域，每区 100 台，封路作用于中心区。
2. GPU 按同一时刻的队列查前车和下游队尾，限制速度和车距。路口依据等待时间和稳定 ID 仲裁，检查下游余量，更新队列并投影转弯轨迹。这里的邻域是通道前后关系，避让限于纵向跟车、入口让行与路口互斥。它没有实现任意三维空间的近邻搜索或自由转向避障。
3. 渲染器让 GPU 直接写既有实例输出。切换材质槽、可见前缀时可重投影，不重置模拟。当前计算和绘制分别提交。即使位姿上传为零，设备内部依然读写状态及每个可见实例 68 B 的输出。十万档全量提交时，单次实例输出为 6.8 MB。
4. 步数、槽或可见数改变时更新 16 B 配置。81 节点场景每次改变封路状态更新 52,504 B 控制表。每次观察读回每区 32 B，万档 3,200 B，十万档 32,000 B。试验每 120 步观察一次。交互预览在输入变化或约 250 ms 时刷新。原生检查点同步等待，WebGPU 异步读取，`observedTick` 标注结果时刻。浏览器仍有视图通信。
5. 默认 `NetworkFlow` 保留双精度与逐车查询。`GpuNetworkFlow` 沿路距离用每米 60,000 单位，速度按 0.001 m/s 量化，固定 60 Hz。WKWebView 采用独立 JS 实现，分定点和浮点两组。第 480 步两组累计送达分别为 5,709 / 5,706 和 57,192 / 57,157。各自组内逻辑检查点一致，跨组会因量化改变路口决策。需要同步玩法状态、物理联动或不支持计算的设备可继续用 CPU 组件。

## Web 与原生功能验证

- [SDK 记录](kernel/sdk.json)包含 257 路传感器。未绑定网格，先走两步、排队读回、改参数，再走一步，核对两次结果。Web 未绘制，原生工具在完成计算和释放后才显示空场景。
- 32,768 颗星与两区 16 个移动体均在 macOS Metal 和 Chrome WebGPU 上运动。第 6 和 36 帧画面分别跨端逐像素一致。星群的 34 个稳态帧、车流的 31 个稳态帧均没有上传实例。星群的 Web 稳态总传输上限仍有 352 B。
- [GPU 规则测试](../tools/three/reference/city/kernel-check.mjs)直接在 WebGPU 执行 WGSL，独立 JS 作为参照。5 组共 1,355 步、31 个检查点，覆盖同龄竞争、出口占用、同时出入、128 台长队、隐藏区域、封路和开路。城市对照只核对聚合状态与截图，小规模专项再核对逐行状态和输出。
- Chrome 的 Tide3D WebGPU 和 three.js WebGL 跑了两种数值模式的切档、近景、暂停、恢复和重开。NSH 两宿主使用脚本回放。未从回放推断真机触摸体验。

## CPU 对照

Apple M4，macOS 27.2.1 和 iPhone 16 模拟器 iOS 18.6，NSH Release。原生使用 QuickJS、wgpu Metal，WKWebView 使用 JS 模拟和原版 three.js r188 WebGLRenderer。两侧共享场景、相机、种子、尺寸和输入，申请抗锯齿，采用同一套非光照色板与简化街区。各自独立启动。没有将 three.js 的 WebGPU compute 纳入这一组。

每个回调走一个模拟步，每阶段 120 步，去掉前 20 次。依次日间全景、封路近景全量提交、封路近景仅提交 100 台、夜间解封。局部提交仍模拟全部区域。表中是四个等长窗口的平均 CPU 工作耗时，单位 ms / 回调。原生取包含 JS 的 CPU 编码区间，含窗口末尾的同步观测，WebView 取 JS 模拟至渲染提交的墙钟时间，计时精度较粗。两者都不测上屏或独立 GPU 耗时。macOS 原生和 WebView 日间回调约 120 和 60 次/秒，模拟器两侧约 60 次/秒。回调频率受宿主调度影响。

| 平台和渲染区 | 规模 | 原生定点 GPU | WebView 定点 JS | CPU 耗时降幅 | 原生浮点 Rust | WebView 浮点 JS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| macOS 1360 × 1158 | [1 万](kernel/kernel-macos-10000.json) | 0.721 | 2.467 | 70.8% | 0.905 | 2.383 |
| macOS 1360 × 1158 | [10 万](kernel/kernel-macos-100000.json) | 0.592 | 3.785 | 84.4% | 1.865 | 3.485 |
| iOS 模拟器 1179 × 1584 | [1 万](kernel/kernel-ios-simulator-10000.json) | 0.841 | 2.125 | 60.4% | 1.340 | 2.197 |
| iOS 模拟器 1179 × 1584 | [10 万](kernel/kernel-ios-simulator-100000.json) | 0.776 | 3.715 | 79.1% | 2.234 | 3.900 |

- 仅日间十万全景，90,961 台移动。macOS 原生 0.590 ms，WebView 3.920 ms。模拟器原生 0.702 ms，WebView 3.890 ms。[第一遍记录](kernel/initial/)同样保留。第一遍十万四阶段均值分别约 0.697 / 3.902 和 0.754 / 3.808 ms。短窗口波动不能用于推断十万比一万更快。
- 两档定点原生的每个窗口均有 100 次调度，采样期实例流与种子、控制上传均为 0 B。浮点原生实例流平均每回调 50,964 / 491,080 B。两者经 JS 传送的位姿均为 0 B。采样窗口不含启动、阶段切换和初次配置成本。
- [万档](kernel/kernel-pixels-10000.json)与[十万档](kernel/kernel-pixels-100000.json)模拟器同一步渲染区 RGB 平均绝对误差分别为 0.418–0.558 和 0.549–2.590（满量程 255）。十万日间全景约 9.12% 的像素至少一个通道差值超过 16。macOS 城市组没有截图，不据此声称像素一致。
- [模拟器连续两轮](kernel/sustained-summary.json)共 960 步，每侧计 800 个回调。原生共读回 256,000 B。回调间隔超过 25 ms 的次数原生 4 次，WebView 0 次，双方均无超过 50 ms 的样本。原生最差窗口间隔 P99 为 27.078 ms，WebView 为 19 ms。两轮只有约十几秒，不能推断长期帧稳定性。进程内存和 CPU 统计不含 WebKit 子进程。未连接可用手机，真机功耗、温升、GPU 时间与上屏帧率仍为空。

## 复核

只核对仓库中的原始 JSON 可直接执行 `node tools/three/reference/city/check-kernel.mjs`。重新采集需要按 [NSH 说明](../examples/nsh-city/README.md)构建 Web、原生工具与两套 Apple Release，设置已启动模拟器 `SIM`。启动本地站点后执行以下命令，裁剪顶边 513 仅适用于本次竖屏设备。

```sh
p=tools/three/reference/city
node "$p/kernel-check.mjs"
node "$p/kernel-web.mjs"
node "$p/input.mjs" --scale --kernel
node "$p/input.mjs" --scale
for n in 10000 100000; do
  for k in kernel float; do
    export CITY_RESULTS="target/city/review/$k/$n"
    flag=""
    if test "$k" = kernel; then flag=--kernel; fi
    node "$p/compare.mjs" --count "$n" $flag
    node "$p/compare.mjs" --count "$n" $flag --ios "$SIM"
    node "$p/pixels.mjs" 513 --count "$n"
  done
done
export CITY_RESULTS=target/city/review/sustained
node "$p/compare.mjs" --count 100000 --kernel --ios "$SIM" --cycles 2
node "$p/mobile-report.mjs" "$CITY_RESULTS/ios-simulator/compare.json" > target/city/review/sustained-summary.json
unset CITY_RESULTS
mkdir -p target/city/review/sdk
cp target/kernel-check/report.json target/city/review/sdk/
node "$p/check-kernel.mjs" target/city/review
```

真机应改用已安装开发构建的 `--device` 路径并对结果执行 `mobile-report.mjs <compare.json> --physical`。此开关拒绝模拟器记录。
