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

对照命令分别启动两个全新进程，结束时关闭测试进程。iOS 只操作标识为 `dev.tide3d.pocketcity` 的应用。输出在 `target/city/results`。原生和 WebView 都要给出 100 个正帧间隔，五个检查点的像素尺寸和全局统计必须相同。计时取自 NSH 的渲染时钟与 WKWebView 的 requestAnimationFrame，包含宿主节奏限制。用 `node "$p/pixels.mjs" 489` 检查本次模拟器的五组原图。489 是本次竖屏内容区上边缘的物理像素坐标，其他设备应以截图实测为准。它和下面的交互命令都需要 [Playwright](../../docs/compare.md)。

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
