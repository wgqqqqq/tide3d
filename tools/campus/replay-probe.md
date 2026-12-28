# 原入口的原生回放

这是 Alpha-2 的兼容性检查。用独立开发包启动本地应用的原始入口，在 QuickJS 宿主注入按键，运行 36 帧脚本和 Rust 渲染。保留第 6、36 帧的 3D 目标。与[浏览器实时入口及单视角渲染](runtime.md)分开统计。

准备[原生构建环境](../three/native/README.md)和[模拟器](../../examples/mobile/JS.md)，在仓库根目录执行。只对受信任的本地游戏使用。构建产物含原应用代码和素材，仅供本机验证，不要提交或分发。

```sh
npm ci --prefix tools/campus
npm ci --prefix tools/three/native
node tools/three/build.mjs
export TIDE_SCENE=probe
export TIDE_JS_OUT="$PWD/target/app-probe"
node tools/three/native/application.mjs ../qiushi-city/game --walk

cargo build --release --locked -p tide3d-js --bin tide-js
target/release/tide-js "$TIDE_JS_OUT"

sh examples/mobile/build-ios.sh
node examples/mobile/js.mjs ios "$SIM"
TIDE_ANDROID_EMULATOR=1 sh examples/mobile/build-android.sh
node examples/mobile/js.mjs android "$ANDROID_SERIAL"

node tools/campus/replay-probe.mjs
```

- 同一次构建的 JS 包供三个原生目标共用。打包器排除音频导入，保留项目入口、开发检查接口、DOM 节点和部分 Canvas2D 纹理功能。没有浏览器 CSS 布局和 UI 合成。移动测试使用空闲的 `dev.tide3d.probe` 包名，结束后自动卸载。大型应用在高负载模拟器上可能需要超过 15 分钟才能完成首次初始化，独立回放预留 30 分钟。常规 `TIDE_SCENE=js` 的实际呈现检查仍然保留。
- 要求应用从标题状态进入游戏，按住 W 后发生位移。检查两个读回画面的变化。工具默认核验三端，后面可指定已完成的平台，例如 `node tools/campus/replay-probe.mjs macos ios`。报告在 `$TIDE_JS_OUT/results/walk.json`，各平台目录包含 CPU 与队列完成时间记录、PNG 和输入后状态。不同宿主的随机对象和精度会产生差异。
- 每帧传入 1/30 秒的模拟步长，预热 6 帧，采 30 帧。CPU 用时从进入原生绘制到队列提交，包括游戏逻辑、场景同步、资源传输与绘制编码。实际运行可能远慢于传入的时钟。队列完成时间还包括主动等待，图片读回在计时之外。各项均不能直接视为呈现帧率、硬件时间或真机表现。
