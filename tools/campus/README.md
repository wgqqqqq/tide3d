# 海风速递 · Coastal Post

直接运行外部项目请看[求是之城原作运行验证](runtime.md)。

一个由 three.js 场景图驱动的原创校园配送游戏。左右移动鼠标或在屏幕内侧横向滑动，自动前进的小车会跟随换道。金环里是包裹，撞到路锥损失一格耐久。一圈最多收取 28 件。蓝绿色横条表示完赛，红色表示耐久耗尽，结束后再次移动即可重开。航拍用于观察全景，驾驶时选晴天或雨天。

[求是之城的源码审计](audit.md) 与本目录的游戏回放相互独立。审计只读分析第三方 TypeScript。下方所有回放使用原创场景。测试没有移植原作或测量原作性能。

## 运行

从 Tide3D 根目录执行。需要 Node 22.15+、Rust 和相邻的 three.js r188 检出目录，参见[宿主与工具链](../three/native/README.md)。Web 需要本地支持 WebGPU 的 Chrome 和 wasm-bindgen，原生宿主用 QuickJS 运行打包的 JS。

```sh
npm install --prefix tools/three/native
npm ci --prefix tools/campus
npm run check --prefix tools/campus
node tools/campus/test.mjs
node tools/three/native/run.mjs web tools/campus/avenue.ts tools/campus/rain.ts tools/campus/aerial.ts
```

把最后一行的 `web` 换成 `macos`、`ios` 或 `android` 即可切换宿主。运行入口只导入 `three`，打包时选择实现。游戏源文件在各目标间共用。`world.ts` 生成校园和分区，`course.ts` 处理弯道、换道、取件和碰撞，`game.ts` 连接场景、相机、交互和渲染循环。三个小入口分别固定晴天、雨天和航拍。

## 负载和边界

参照上游固定版本的 [Campus](https://github.com/jc371115833-cmd/qiushi-city/blob/4e04504aff259f905a7be6004753080e827ae1d7/game/src/world/campus.ts#L197-L349) 和 [Crowd](https://github.com/jc371115833-cmd/qiushi-city/blob/4e04504aff259f905a7be6004753080e827ae1d7/game/src/simulation/crowd.ts#L118-L250) 初始化记录，选择 10,581 棵树、764 盏灯、186 名行人、46 辆行驶车辆和 216 辆停放车辆。这些数值只代表对象数量。地图、125 栋教学楼、钟楼、行车路线、模型和游戏规则独立生成。行人与车流是沿环线移动的实例。路灯是几何模型。没有导入原作资源，没有模拟原作导航、任务、室内、动态分辨率或多遍反射。

静态对象按区域与距离分层组织。较大的远景批次让自动渲染路径有机会选择 GPU 剔除。近景保留更小的细节分区。雨天使用 FogExp2 和实例化顶点色，雨丝是细长的不透明实例。晴天和雨天打开太阳阴影，航拍关闭阴影。见[宿主能力](../../packages/three/README.md)。

## 六组实现的复测

按[浏览器说明](../../docs/compare.md)配置 Playwright。先设置 `SIM` 为已启动的 iOS 模拟器 UDID，`ANDROID_SERIAL` 为已启动的 arm64 Android 模拟器序列号。移动端命令会安装开发构建。先完成打包，再构建各端。每次改动游戏或 renderer 绑定后需要重新生成并打包。

```sh
export TIDE_JS_OUT=target/campus
node tools/three/build.mjs
node tools/campus/build.mjs
cargo build --locked --release -p tide3d-js --bin tide-js
TIDE_SCENE=js sh examples/mobile/build-ios.sh
TIDE_SCENE=js TIDE_ANDROID_EMULATOR=1 sh examples/mobile/build-android.sh
node tools/three/native/mac.mjs
node tools/campus/browser.mjs
node examples/mobile/js.mjs ios "$SIM"
node examples/mobile/js.mjs android "$ANDROID_SERIAL"
node tools/three/native/metrics.mjs
node tools/campus/fog.mjs
node tools/campus/report.mjs
node tools/campus/play.mjs
node tools/campus/smoke.mjs
```

`target/campus/report.html` 可以离线切换视图、帧、渲染器和计时指标，`summary.json` 保留各轮原始数据。`play.html` 是含 WebGPU 和两个 WebGL2 实现的单文件试玩版，可直接在支持本地文件的桌面 Chrome 中打开。WebGPU 不可用时可选择原版 WebGL2。

原版 WebGL2 对照分别来自 npm 的 three@0.180.0 和相邻检出的固定 r188 版本。每个场景的 Tide3D 包只生成一次，四个宿主都校验 SHA-256。`source.json` 另记全套 TypeScript 的行数和摘要。行数包含空行与注释，排除运行时、打包器、页面外壳和回放工具。

每组固定 640×400，从第 0 帧开始，以每步 1/30 秒回放 36 帧，前 6 帧预热。第 5 和 35 帧保存 RGBA。RGB MAE 是所有像素三个通道上绝对误差的均值，范围 0–255。`fog.mjs` 在相同航拍姿态下只关闭雾，再比较一帧。

- `cpu` 包含脚本、数据同步、编码和提交。
- `completion` 从同一起点算到等待结束。原生端轮询设备，WebGPU 等待队列完成，WebGL2 回读单个像素。这些同步路径有各自的开销。截图与屏幕呈现不在计时内。
- 样本是短时串行帧，没有测持续 FPS、功耗或真机表现。r180 在阴影绘制之后重置统计，r188 在阴影绘制之前重置。Tide3D 的计数来自引擎批次，跨实现的 draw calls 无法直接等价比较。
