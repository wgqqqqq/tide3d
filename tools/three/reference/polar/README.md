# Polar Greenhouse · 独立创作与复验

[评测说明和结果](../../../../docs/alpha-2-polar.zh-CN.md) · [统一创作任务](brief.zh-CN.md) · [封存后追加的任务](change.zh-CN.md)

两名作者只拿自己的公开文档、类型声明、相同任务和同配置的 Web 启动黑盒。原版使用 r188 源码仓库的公开手册和类型，Tide3D 组还拿到两包公开文档及声明。`v1` 封存首版。维护版入口为 [原版](vanilla/main.ts) 与 [Tide3D](../../../../examples/polar-greenhouse/main.ts)。`README.md` 内的作者自测记录不包含后续独立验收。复制游戏时保留相邻模块。

## 本轮复验

在 Tide3D 根目录操作。参照[宿主准备](../../native/README.md)和[浏览器配置](../../../../docs/compare.md)，使用 Apple Silicon Mac、macOS 14+、Xcode、Node 22.15+、Playwright、Chrome、Rust 和 Prettier 3.5.3。`../three.js` 需含 r188 的固定提交。已有本轮构建可以跳过前三项准备命令。从其他 SDK 版本复验请单独保存结果。

```sh
npm ci --prefix tools/three/native
npm ci --prefix tools/campus
node tools/three/build.mjs
cargo build --release --locked -p tide3d-js --bin tide-view

p=tools/three/reference/polar
mkdir -p target/polar
xcrun clang -O2 -fobjc-arc -mmacosx-version-min=14.0 -framework Cocoa -framework WebKit "$p/WebKit.m" -o target/polar/Polar-WebKit
node "$p/typecheck.mjs"
node "$p/run.mjs" all v1 story
node "$p/run.mjs" all v2 story
node "$p/run.mjs" all v2 change
node "$p/verify.mjs"
PRETTIER=prettier node "$p/cost.mjs"
node "$p/publish.mjs"
python3 -m http.server 47862 --bind 127.0.0.1 --directory target/polar/Web
```

`run.mjs` 也能单跑 `three`、`webkit`、`web` 或 `metal`。原版桌面是测试用 WKWebView。桌面窗口请保持可见。每次运行使用独立存档。`story` 中途冷启后继续到天亮，再试另一开局和失败重开。`change` 实际启动首版存档，不预制 JSON。后续三次进程分别恢复运输、抢修后撤销、重新派修后继续。`routes.mjs` 发按键，`probe.mjs` 每帧至多推进 60 个原游戏固定步，不改玩法状态。`verify.mjs` 对比同一作品两个宿主的包、观测值和截图。结果在 `target/polar`。复测只打开必要页面，发布目录不包含探针。

另开终端，在仓库根目录运行正常时钟验证。Web 直接操作发布页，按 P 观察真实存档并留存结局截图，结局文字需要人工核对。macOS 测试包附加输入与观测脚本，由宿主读取帧状态时触发，不替换原循环。两条路线按各自的玩家手册，原版先供暖，Tide3D 先采矿。每次约三分钟。

```sh
p=tools/three/reference/polar
node "$p/live.mjs" http://127.0.0.1:47862/
node "$p/live-mac.mjs" webkit
node "$p/live-mac.mjs" metal
target/polar/Polar-WebKit "$PWD/target/polar/Web/three/index.html"
target/release/tide-view "$PWD/target/polar/Web/tide/game.js"
```

这里的脚本复验已有游戏。独立创作时间和失误来自真实首次交付，不能用重新跑脚本的时间替代。若再做一轮，请使用新上下文和新任务，避免提前泄露维护条件。
