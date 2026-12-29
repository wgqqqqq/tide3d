# 在 NSH 里测量 Tide3D

一个 NSH 0.11 Rust 面板只挂一个活动视图。点上方按钮切换宿主并重开。原生路径用 QuickJS、Rust 路网模拟和 Metal 渲染。对照组在 NSH WebView 内运行 three.js r188 的 WebGLRenderer 和独立 JS 模拟。两侧共用相同的 TS、种子、街区生成算法、渲染尺寸规则和 NSH 控件。

## 准备

以下命令均从 Tide3D 根目录执行。先完成 [JS 宿主准备](../../tools/three/native/README.md)，包括相邻的 three.js 检出、工具 npm 依赖、wasm32 目标与匹配的 wasm-bindgen。安装 NSH CLI 0.11.0。iOS 模拟器还需要 Xcode、Apple Silicon 与 `rustup target add aarch64-apple-ios-sim`。

```sh
node tools/three/build.mjs
node tools/three/reference/city/build.mjs
nsh check examples/nsh-city
nsh run examples/nsh-city --target macos
```

`build.mjs` 严格检查 TS，然后生成 `target/city/native.js`、`three.html` 和 `site/`。前两个文件在构建时嵌入应用，修改 TS 后须重跑打包。普通 Web 预览可用 `python3 -m http.server 47866 --bind 127.0.0.1 --directory target/city/site`，访问 [本机预览](http://127.0.0.1:47866/)。此路径没有嵌入 NSH。

## Release 对照

`apple.sh` 复用 NSH 生成的 Rust runner，在单独输出目录编译。脚本依赖 0.11 的生成目录布局。运行前可用 `xcrun simctl list devices booted` 找到已启动的 iPhone 模拟器，把其 UDID 赋给 `SIM`。

```sh
p=tools/three/reference/city
bash "$p/apple.sh" macos
node "$p/compare.mjs"
bash "$p/apple.sh" ios "$SIM"
node "$p/compare.mjs" --ios "$SIM"
```

对照命令分别启动两个全新进程，结束时关闭测试进程。iOS 只操作标识为 `dev.tide3d.pocketcity` 的应用。输出在 `target/city/results`。原生和 WebView 都要给出 100 个正帧间隔，五个检查点的像素尺寸和全局统计必须相同。计时取自 NSH 的渲染时钟与 WKWebView 的 requestAnimationFrame，包含宿主节奏限制。用 `node "$p/pixels.mjs" 513` 检查本次模拟器的五组原图。513 是本次竖屏内容区上边缘的物理像素坐标，其他设备应以截图实测为准。它和下面的交互命令都需要 [Playwright](../../docs/compare.md)。

```sh
# 每项独立运行，交互测试要求上面的本地站点仍在运行。
node "$p/input.mjs"
cargo run --locked --release -p tide3d-world --example network_bench
cargo build --locked --release -p tide3d-js --bin tide-agent --bin tide-js
node "$p/parity.mjs" --native
node "$p/bench.mjs" --native
node "$p/bench.mjs" --native --unpacked
node "$p/channels.mjs" --native
```

`input.mjs` 在普通 Chrome 中实际点击两组控件。`compare.mjs` 走相同的脚本时间线，不测试触摸。`bench.mjs` 计时包括模拟、导出可见矩阵和同步三组实例，省略绘制与等待刷新。`channels.mjs` 用同一游戏分别打开和关闭部分实例同步，检查对应画面与提交字节。结果见[验收记录](../../docs/alpha-2-pocket-city.zh-CN.md)。

## 可选的 GPU 模拟

万级和十万级可用 `TIDE_CITY_KERNEL=1 TIDE_CITY_COUNT=100000 nsh run examples/nsh-city --target macos`。Web 预览访问 [GPU 模式](http://127.0.0.1:47866/?kernel=1)，再选择 1 万或 10 万。100 台交互关卡继续用原有模拟。`TIDE_CITY_KERNEL` 只检查变量是否存在，使用默认模式时请移除它。

给原生对照命令加 `--kernel`，同一对照中的 WKWebView 会使用匹配的 JS 定点算法。默认组继续用 Rust 与 JS 浮点算法。详见[结果与复核](../../docs/alpha-2-kernel.zh-CN.md)、[通用计算](../../packages/engine/GPU-KERNEL.md)与[路网组件](../../packages/engine/GPU-NETWORK.md)。

## 万级和十万级对照

点右上角的车辆数量可在 100、1 万和 10 万之间切换。规模变化会重置模拟。大规模档用单网格车辆和低细节的外圈街区，中心街区仍可封路。近景只提交中心区域的车辆，其他区域继续运行。普通 Web 预览也有同样的规模选择器。

```sh
p=tools/three/reference/city
cargo run --locked --release -p tide3d-world --example network_regions
node "$p/regions-parity.mjs"
node "$p/input.mjs" --scale
for n in 10000 100000; do
  node "$p/compare.mjs" --count "$n" --variants
  node "$p/compare.mjs" --ios "$SIM" --count "$n"
  node "$p/pixels.mjs" 513 --count "$n"
done
# 单独保留模拟器请求不同 GPU 路径的结果
CITY_RESULTS=target/city/ios-extra node "$p/compare.mjs" --ios "$SIM" --count 100000 --variants
CITY_RESULTS=target/city/ios-extra node "$p/pixels.mjs" 513 --count 100000 --paths
```

每种规模的输出保存在 `target/city/scale/<数量>/<平台>`。默认对比原生自动路径和 WKWebView。传入 `--variants` 额外运行下表中的原生控制实验。可选路径受设备能力限制，按结果中的 `profile.path`、`dispatches` 读实际选择。命令在第 120、240、360、480 步核对状态。每段预热 20 次，收集 100 个回调间隔和 CPU 耗时。模拟器截图时暂停推进。工具不会用帧率阈值判定正确性。

原生程序可单独设置 `TIDE_CITY_COUNT=100000` 起步。默认在 NSH 渲染线程直接编码可信的本地脚本。设置 `TIDE_CITY_WORKER=1` 可回到独立 Worker。设置 `TIDE_CITY_SERIAL=1` 禁用分区并行，`TIDE_CITY_COPY=1` 显式读回实例矩阵，`TIDE_RENDER_MODE=direct|gpu|auto` 选择请求的渲染路径。前三个开关以变量存在为准，结束后取消设置。详见[分区 API](../../packages/engine/NETWORK.md)和[测试记录](../../docs/alpha-2-city-scale.zh-CN.md)。

## 第二十八轮的移动端成本拆分

默认路径自动选择线程预算和实例格式，对有明确版本号的固定布景启用复用。下面的命令在同一 release 程序中逐项关闭优化。先按上文完成 Web 及 Apple 两端的构建，设置已启动的 iPhone 16 模拟器标识 `SIM`。测试期间关闭其他性能任务。

```sh
p=tools/three/reference/city
node packages/three/stream-check.mjs
node "$p/regions-parity.mjs"
node "$p/input.mjs" --scale
for n in 100000 10000; do
  export CITY_RESULTS=target/city/resident/$n
  modes=baseline,dense,live
  if [ "$n" = 100000 ]; then modes="$modes,serial,fixed6,driven"; fi
  node "$p/compare.mjs" --count "$n" --ios "$SIM" --modes "$modes"
  node "$p/compare.mjs" --count "$n" --modes "$modes,copy,direct"
  node "$p/pixels.mjs" 513 --count "$n"
  node "$p/pixels.mjs" 513 --count "$n" --against baseline --exact
done
unset CITY_RESULTS
```

每次测量都会先跑 `gpu`（GPUView 自动路径）与 `three`（WKWebView）。`--modes` 选择附加配置，`--variants` 运行全部附加项。各配置启动独立进程。

| 配置 | 相对默认路径的变化 |
| --- | --- |
| `baseline` | 完整矩阵上传、普通场景提取、固定最多 6 线程。模拟上轮设置，程序仍用当前版本 |
| `dense` | `TIDE_INSTANCE_STREAM=dense` 只关闭紧凑实例流 |
| `live` | `TIDE_CITY_LIVE=1` 只关闭布景复用，每帧普通 `render` |
| `fixed2` / `fixed4` / `fixed6` | `TIDE_WORLD_WORKERS` 覆盖调度上限与自动校准 |
| `serial` | 串行推进和导出 |
| `copy` | 从 JS 同步矩阵，使用普通场景提取 |
| `direct` / `driven` | 请求直接绘制或 GPU 剔除。实例格式单独选择 |
| `worker` | 使用独立 QuickJS Worker |

`profile.meanMs` 的五个分项可相加，详细口径见 [NSH](../../docs/nsh.md)。WebView 的 `jsPhases` 在 JS 内分别计时推进及姿态写入。每阶段的 `workerCount` 和 `exportWorkerCount` 表示最后一个样本的调度上限，`workerLimit` 为进程允许的上限。`--against baseline --exact` 在任意视口像素不同时返回失败。结果见[第二十八轮报告](../../docs/alpha-2-resident.zh-CN.md)。

## 第三十一轮的并行增量与持续负载

按顶部说明构建 Release 并设置 `SIM`。默认执行原生与 WKWebView 两组。`r30` 在同一程序内启用上轮视图同步与选路，`parallel` 固定分片编码，`delta` 和 `full` 为原差分与全量对照。`profile.batches.parallel` 统计编码方式，1 万辆在调用线程执行，10 万辆可使用共享线程池。每个阶段核对状态和视口，模拟器另核对截图。以下像素偏移适用于本次 iPhone 16 模拟器。

```sh
p=tools/three/reference/city
for n in 100000 10000; do
  export CITY_RESULTS=target/city/parallel/$n
  node "$p/compare.mjs" --count "$n" --ios "$SIM" --modes r30,parallel,delta,full
  node "$p/compare.mjs" --count "$n" --modes r30,parallel,delta,full
  node "$p/pixels.mjs" 513 --count "$n"
  for mode in r30 parallel delta full; do
    node "$p/pixels.mjs" 513 --count "$n" --against "$mode" --exact
  done
done
unset CITY_RESULTS
node "$p/check-parallel.mjs" target/city/parallel
CITY_RESULTS=target/city/continuous node "$p/compare.mjs" --ios "$SIM" --count 100000 --cycles 2
node "$p/mobile-report.mjs" target/city/continuous/ios-simulator/compare.json
```

`--cycles` 可设为 1 至 120。多轮连续运行不重置世界，不采集截图。先在已配对的真机安装签名包，再执行以下命令。模拟器记录会被 `--physical` 拒绝。

```sh
CITY_RESULTS=target/city/phone node "$p/compare.mjs" --device "$PHONE" --count 100000 --cycles 10
node "$p/mobile-report.mjs" target/city/phone/ios-device/compare.json --physical
```

不传目录运行 `node "$p/check-parallel.mjs"` 可复核[仓库记录](../../docs/alpha-2-parallel.zh-CN.md)。独立 GPU 流另用 `node "$p/autonomous.mjs"`，需先构建 Web SDK 和 Release 版 `tide-js`。

## 第三十轮的 CPU 与数据搬运对照

本节为历史协议，重跑使用提交 `ff9c053`。

先构建上述 Release 应用，设置 `SIM`。为保证各配置独立计时，避免同时运行编译或其他 GPU 测试。默认 `gpu` 和 `three` 始终执行，验证第 120、240、360、480 步的视口和模拟摘要。每个阶段观察最后 100 次回调。自动选择和强制路径的原生图像应完全相同。

```sh
p=tools/three/reference/city
for n in 100000 10000; do
  export CITY_RESULTS=target/city/motion/$n
  modes=r29,motion,delta,full
  if [ "$n" = 100000 ]; then modes="$modes,unfused,scan"; fi
  node "$p/compare.mjs" --count "$n" --ios "$SIM" --modes "$modes"
  node "$p/compare.mjs" --count "$n" --modes "$modes"
  node "$p/pixels.mjs" 513 --count "$n"
  for mode in $(echo "$modes" | tr , ' '); do
    node "$p/pixels.mjs" 513 --count "$n" --against "$mode" --exact
  done
done
unset CITY_RESULTS
node "$p/check-motion.mjs" target/city/motion
```

| 选项 | 对应设置 |
| --- | --- |
| `r29` | 同一程序启用旧场景检查、分步导出和固定差分 |
| `full`、`delta`、`motion` | `TIDE_INSTANCE_STREAM` 固定全量、差分或 GPU 预测修正 |
| `scan` | `TIDE_RETAINED_SCAN=1` 切回旧场景检查 |
| `unfused` | `TIDE_FUSION=off` 恢复推进与导出分步执行 |

`profile.batches` 按 100 次回调合计各编码路径、融合批次与校准批次。`retainedTracking` 记录场景检查方法。`unfused` 和 `scan` 仍自动选择编码，需同时查看实际选择。固定 `motion` 仍可在修正包过大时发送全量。运行 `node tools/three/reference/city/check-motion.mjs` 可离线核对[实测记录](../../docs/alpha-2-motion.zh-CN.md)。

## 第二十九轮的增量流对照

以下为历史协议。重跑本节使用提交 `04cc490`。当前构建的自动选择可能采用其他编码，使用上方第三十轮命令。

使用上一节的准备命令重新构建 Web、macOS 和 iOS 模拟器。只要绑定的是受支持的大批量直立平面实例，位姿更新就自动尝试无损增量。固定布景可用 `renderer.renderRetained(scene, camera)`，SDK 检查常用变换、灯光、层级、材质与属性版本。自由编辑的场景仍可调用 `render`。见 [SDK 限制](../../packages/three/README.md)。

```sh
p=tools/three/reference/city
node packages/three/stream-check.mjs
node "$p/regions-parity.mjs"
for n in 100000 10000; do
  export CITY_RESULTS=target/city/delta/$n
  modes=previous,full,manual
  if [ "$n" = 100000 ]; then modes="$modes,driven,legacy"; fi
  node "$p/compare.mjs" --count "$n" --ios "$SIM" --modes "$modes"
  node "$p/compare.mjs" --count "$n" --modes "$modes"
  node "$p/pixels.mjs" 513 --count "$n"
  for mode in previous full manual; do
    node "$p/pixels.mjs" 513 --count "$n" --against "$mode" --exact
  done
done
unset CITY_RESULTS
node "$p/check-delta.mjs" target/city/delta
```

无设备时可运行 `node tools/three/reference/city/check-delta.mjs`，检查仓库附带的两档原始结果。此命令只核对已有证据，不重新测量帧耗时。

| 选项 | 其余条件相同时的变化 |
| --- | --- |
| `previous` | 使用上轮的手动场景版本、16 B 全量位姿及旧版分类。与其余对照共用本轮可执行文件和视图参数去重 |
| `full` | 保留自动检查，关闭位姿增量。环境变量为 `TIDE_INSTANCE_STREAM=full` |
| `manual` | 保留增量，显式传场景版本。环境变量为 `TIDE_CITY_MANUAL=1` |
| `driven` 与 `legacy` | 都强制请求 GPU 剔除，后者用 `TIDE_VISIBILITY=legacy` 对照旧版分类与尾部处理 |

`profile.streamByteStats` 统计整个采样窗口的 100 次绑定流写入量。`streamBytes` 仍为末次回调。位姿包之外的配置、材质、灯光等不计入，`copy` 路径请查看 `instanceBytes`。`viewBytesTotal` 为 100 次主视图 uniform 写入的总字节数。`planarClassified` 为最后一次回调使用平面专用剔除的数量。参见 [实验结果](../../docs/alpha-2-delta.zh-CN.md)。

### iPhone 真机

```sh
rustup target add aarch64-apple-ios
p=tools/three/reference/city
bash "$p/apple.sh" ios-device
node tools/compare/devices.mjs list
```

脚本输出独立的 iPhoneOS 开发包目录。使用覆盖 `dev.tide3d.pocketcity` 和目标设备的 iOS Development 描述文件与开发证书签名。将 `APP` 设为签名后的 .app 路径，`PHONE` 设为上述列表中的真机标识。连接并解锁已启用开发者模式的 iPhone。

```sh
codesign --verify --strict "$APP"
xcrun devicectl device install app --device "$PHONE" "$APP"
for n in 10000 100000; do
  CITY_RESULTS=target/city/delta/$n node "$p/compare.mjs" --device "$PHONE" --count "$n" --modes previous,full,manual
done
```

`--device` 通过 CoreDevice 核验物理设备，拒绝模拟器及不可用的手机。使用已安装的应用，在两个视图之间通过独立进程重放。报告写入 `ios-device/`。真机不插入模拟器截图等待。iOS 的 `hostProcess` 是阶段结束时的宿主进程快照，包含 RSS、峰值、物理占用和系统热状态。WebContent 与 GPU 子进程没有计入。不能按两组宿主 RSS 判断整体内存优势。队列完成回调不计作硬件 GPU 时间。设备断连或缺少日志会导致验收失败。
