# 本地应用兼容性实测

`runtime.mjs` 在单独的 Chrome 测试页中直接加载本地 [求是之城 4e04504](https://github.com/jc371115833-cmd/qiushi-city/tree/4e04504aff259f905a7be6004753080e827ae1d7/game) 的 `index.html` 和 `src/main.ts`。用原作自带的开发模式检查入口判断标题页、进入游戏和角色位置。游戏代码不写回，浏览器应用代码只在内存中使用。仓库中不包含原作或其资产。[静态审计](audit.md) 是更早的声明快照，不能代替运行验证。

## Web

使用可信本地检出目录和新的浏览器上下文。需要游戏入口、TypeScript、CSS、JSON、字体、图片、NOTICE 和 LICENSE。音频导入在读取文件之前被排除。页面资源由 Playwright 拦截器直接响应，外部请求被阻止。参见[上游声明](https://github.com/jc371115833-cmd/qiushi-city/blob/4e04504aff259f905a7be6004753080e827ae1d7/game/NOTICE.txt)。

先按[引擎说明](../three/native/README.md)安装构建依赖和 Playwright。在 Tide3D 根目录执行。

```sh
npm ci --prefix tools/campus
node tools/three/build.mjs
TIDE_JS_OUT=target/compatibility node tools/campus/runtime.mjs ../qiushi-city/game strict three diagnostic
```

- `strict` 记录 Tide3D 默认接口的首个不兼容点。诊断脚本退出成功仅表示已取得报告，需要检查帧数和错误。
- `three` 运行项目使用的 three.js r180 和 WebGL2。
- `diagnostic` 显式开启 Tide3D 的不透明几何诊断模式。使用真实 Rust/Wasm/WebGPU 后端，基础材质或 Lambert 光照、顶点色和实例变换。跳过自定义着色器、透明和 alphaTest 等对象，忽略材质贴图、着色器钩子和复杂材质参数，超出范围的 RGB 被限制在 [0, 1]。这一模式用于检查运行路径、姿态、场景同步和控制，不能判断完整移植性能。

设置 `TIDE_REQUIRE_GAME=1` 后，三种模式都会断言标题页进入游戏、按 W 后有非零位移、至少采集 30 个间隔且无脚本错误。两种 Tide3D 模式还要求 WebGPU 后端实际提交实例。进入游戏后先拍静止图，再开始移动，丢弃前 10 个提交样本。取相邻 30 个主画布提交完成时刻的间隔，不把离屏渲染当作新帧。该时间含应用逻辑和帧调度，未测量真实屏幕呈现时刻。时钟没有锁定，移动距离可能不同。

## 固定画质和固定输入

`TIDE_FIXED=1` 使用游戏的高画质配置，固定游戏内日照时间。脚本核对每次提交的绘图缓冲区为 800×500。先构建当前 SDK。旧版对照可从独立的 `207a967` 工作树执行 `node tools/three/build.mjs`，将产物目录作为 `OLD_SDK`。三个实现都使用本工作树的采样逻辑。前后交换顺序，排除录制数据包的开销。

```sh
export TIDE_REQUIRE_GAME=1 TIDE_FIXED=1 TIDE_SAMPLES=60
run_city() {
  dest=$1
  shift
  TIDE_JS_OUT="target/$dest" node tools/campus/runtime.mjs ../qiushi-city/game "$@"
}
TIDE_BINDINGS="$OLD_SDK" run_city old-a strict
run_city new-a strict three
run_city new-b three strict
TIDE_BINDINGS="$OLD_SDK" run_city old-b strict
node tools/campus/compare-runtime.mjs before=target/old-a before=target/old-b \
  after=target/new-a after=target/new-b three=target/new-a three=target/new-b
unset TIDE_FIXED TIDE_SAMPLES
TIDE_WALK=1 run_city walk strict three
```

`TIDE_WALK=1` 改用 640×400，在标题页派发 Enter 和 W 事件，推进 35 个 1/30 秒步长，去掉前 5 步。对照[原生输入回放](replay-probe.md)的 35 个移动步。`walkCpu` 记录页面动画回调耗时。`intervals` 是相邻画布提交间隔，`gameMs` 是相应渲染调用的墙钟耗时。`trace` 含逐帧矩阵、分批、同步、提交与传输字节统计。固定画质测量保留真实时钟，同样帧数下的行走距离可以不同。测试时不要同时开启两种模式。

## 分开验证应用行为和渲染

`strict` 使用默认渲染器。当前版本支持原作启动时遇到的天空和远景着色器子集，以顶点颜色近似，详见 [SDK 支持表](../../packages/three/README.md)。离屏多采样不可用时，应用自行选择单次渲染。检查 `firstInfo`、`info`、`failures`、`displacement` 和 `heap`。V8 端点读数只统计对应的堆和后备存储，不代表 GPU 驻留、峰值或进程 RSS。

```sh
export TIDE_JS_OUT=target/compatibility
export TIDE_REQUIRE_GAME=1
node tools/campus/runtime.mjs ../qiushi-city/game three strict
```

原生 JS 兼容性基线通过 [可选 HTML 宿主](../three/native/README.md) 加载原入口。此宿主只处理部分浏览器接口，不能保证 CSS 布局、UI 合成和任意游戏交互可用。

## 单视角 GPU 回归

仅对有权限在本地处理的可信应用使用。显式打开 `TIDE_CAPTURE` 会额外写出一个体积较大的本地渲染数据包。它包含几何和贴图，不含脚本，不入库、不发布。采集成本影响测试，请另跑一轮不采集的实时对比。四端读取完全相同的一份数据，原生包只链接 Rust 路径。Web 使用浏览器启动 Wasm、驱动时钟和读取测试结果。渲染过程不执行游戏脚本。不可用这个视图测算游戏 FPS、脚本开销、动态剔除收益或 UI 兼容性。

```sh
export TIDE_JS_OUT=target/compatibility
TIDE_CAPTURE=1 TIDE_REQUIRE_GAME=1 node tools/campus/runtime.mjs ../qiushi-city/game strict
export TIDE_PACKET="$PWD/$TIDE_JS_OUT/view.tide"
out="$TIDE_JS_OUT/results"
cargo run --release --locked -p tide3d-mobile --example packet --features packet -- "$TIDE_PACKET" "$out/macos"
node tools/three/packet-web.mjs "$TIDE_PACKET" "$out/web"
TIDE_SCENE=packet sh examples/mobile/build-ios.sh
node tools/three/packet-mobile.mjs ios "$SIM" "$out/ios"
TIDE_SCENE=packet TIDE_ANDROID_EMULATOR=1 sh examples/mobile/build-android.sh
node tools/three/packet-mobile.mjs android "$ANDROID_SERIAL" "$out/android"
```

移动端参数参考[模拟器说明](../../examples/mobile/JS.md)。使用空闲的 `dev.tide3d.packet` 应用标识，采样后自动卸载。桌面和模拟器读回固定尺寸的 RGBA8 离屏目标。Web 截取同尺寸画布。640 × 400，每端预热 6 帧，再串行测 30 帧。CPU 时间截至提交，completion 还包括 GPU 队列等待与回调调度。Web 的 CPU 时间包含获取画布与提交呈现调用。两者都不是 GPU 硬件时间戳。输出的原生 `view.rgba` 可通过 `tools/compare/frame-metrics.mjs` 的 `png(bytes,640,400)` 转为 PNG。
