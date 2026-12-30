# 一份 three.js 场景，四个宿主

做新游戏时用 `cargo tide new ../my-game --lang ts` 或 `--lang js`。用 `cargo tide play examples/night-watch/main.ts --platform desktop` 直接运行[完整游戏示例](../../../docs/gameplay-foundations.zh-CN.md)。游戏模式将按键、触摸和存档交给游戏。下面的 `run.mjs` 是场景对比工具，保留了切换示例的快捷键。

同一份 JS 或 TS 入口可以生成单文件脚本。macOS、iOS 和 Android 的原生应用用 QuickJS 执行，Web 用浏览器自带的 JavaScript 引擎。宿主注入画布、时钟、事件和渲染器，业务代码沿用 three.js r188 的场景图、数学库、射线拾取与动画。所有宿主使用 Tide3D 的 Rust 渲染器。

| 目标 | 渲染后端 | 交互 |
| --- | --- | --- |
| macOS | Metal | 左右键切换，鼠标拾取，R 重载，Esc 退出 |
| iOS | Metal | 点击屏幕左右边缘切换，内部触摸发送鼠标移动 |
| Android | Vulkan | 同 iOS |
| Web | Wasm + WebGPU | 浏览器事件，页面底部按钮切换 |

## 开始

在 Tide3D 根目录运行。准备稳定版 Rust、Node 22.15+、npm 和 curl。Mac 需要 Metal。Web 另需 `wasm32-unknown-unknown`、`wasm-bindgen-cli 0.2.130` 和[带 WebGPU 的浏览器及 Playwright](../../../docs/compare.md)。移动端需要 [iOS SDK 或 Android NDK 和 libclang](../../../examples/mobile/JS.md)。

```sh
cargo tide starter                      # macOS 默认 QuickJS + Metal，其他平台默认 Web
cargo tide starter --host web --json    # 无头 WebGPU，输出完整报告
```

任选一个命令即可。它只在缺少工具目录 `node_modules` 时执行锁定的 npm 安装，复用 [new 的游戏模板](starter.js) 和 [Agent 运行器](../../../docs/runner.md#agent-cli--alpha-1)，模拟一步并渲染一帧，无窗口、无输入焦点变化。首次需要下载依赖并编译宿主。结果目录 `target/agent/runs/<id>/` 包含 `final.png`、运行记录、脚本和 `THREE-LICENSE.txt`。保留该许可声明。报告沿用 Agent 协议，`headless: false` 表示包含 GPU 绘制，两个宿主仍以无窗口模式运行。需要单独检查原版 three.js 风格的 TypeScript 场景时，可使用下节的交互命令。

### 固定版本和离线构建

游戏打包器和 Web SDK 构建器使用同一份 [r188 文件清单](three.lock.json)。显式 `THREE_DIR`、同级的 `../three.js` Git 检出仍可用，通过 `git show` 读取[固定提交](https://github.com/mrdoob/three.js/tree/9f75186752b0f456519e854f49f326e368bfa956)。没有检出时，工具按需通过 curl 从上游下载所需文件，逐个校验 SHA-256 后写入 `target/three-source/<commit>/`。每次读取均会复核，损坏时按错误中的路径删除该缓存文件，再联网重试。额外的上游文件和完整官方示例对照仍需源码检出。

要离线重跑，请先在线运行一次目标入口和宿主。设置 `TIDE_THREE_OFFLINE=1` 禁用 three.js 下载。已有 npm、Cargo 依赖时也可以同时设置 `npm_config_offline=true` 和 `CARGO_NET_OFFLINE=true`。全新入口可能依赖尚未缓存的加载器。显式指定的检出不含对应提交时，检查 `THREE_DIR` 或取消设置。

### 交互窗口

以下是启动可见窗口或本地服务器的命令。已运行 `starter` 可跳过第一行。

```sh
npm ci --prefix tools/three/native
node tools/three/native/run.mjs macos tools/three/starter/main.ts
node tools/three/native/run.mjs web tools/three/starter/main.ts
node tools/three/native/run.mjs ios tools/three/starter/main.ts
node tools/three/native/run.mjs android tools/three/starter/main.ts
```

任选一个命令即可。Web 默认服务地址为 http://127.0.0.1:8050/ 。移动端默认构建到 `target/mobile`，设置 `SIM` 为已启动的 iOS 模拟器 UDID 或 `ANDROID_SERIAL` 为 arm64 模拟器序列号后，会安装、回放并保留运行窗口。Android 真机构建请去掉模拟器变量，勿发布开发签名包。macOS 和移动端只执行可信的本地打包代码。

把末尾的文件换成自己的 JS 或 TS 入口即可。可同时传多个入口，通过窗口切换。入口文件名请使用字母、数字、下划线或连字符。省略入口时启动默认六个场景。打包器处理 `three`、`@tide3d/three` 和 `three/addons/`，TypeScript 由 esbuild 转译。类型检查与浏览器工程配置见 [npm 包说明](../../../packages/three/README.md)。

[原创校园游戏](../../campus/README.md) 对比同一份 TypeScript 在三个渲染器及四个 Tide3D 宿主中的表现。示例包含实例分区、顶点色、指数雾、单圈配送和碰撞。

## 无窗口 GPU 验证

已打包且受信任的本地脚本可直接运行 `target/release/tide-js --record bundle.js target/checkpoints 768 512 240`。先用 `cargo build --release --locked -p tide3d-js --bin tide-js` 构建。末三项指定像素宽高和最大步数。宿主每步推进 1/60 秒，使用同一份 QuickJS 的 `NativeScene.draw` 和真实 GPU，读回离屏附件。此模式不创建窗口和事件循环，不依赖桌面焦点，不写入正式存档。

在需要截图的帧设置 `globalThis.__tideReplayProbe = {capture: 'hero', done: true}`。非采集帧应清空探针。宿主按标签写出 `hero.rgba` 和 `hero.json`。可用多个标签，最后一帧报告 `done: true`，到达步数上限仍未完成则失败。检查 `surface=false` 和 `offscreenFrames`。离屏结果不衡量呈现延迟、系统输入或窗口生命周期。示例见[叠层回归](overlay.test.mjs)和[官方示例录制器](../official/native.mjs)。

## 用 QuickJS 检查存档和冷启动

完成前面的 npm 准备后，可从仓库根目录试跑现有游戏。首次缺少 `target/release/tide-agent` 时命令会构建它。更新 Rust 宿主后可用 `cargo build --locked --release -p tide3d-js --bin tide-agent` 重建。只运行可信的本地入口。

```sh
node tools/three/native/check-save.mjs examples/polar-greenhouse/main.ts --input D:26,DEP:1 --fields tick,x,z,stock
```

按住 D 走 26 步，继续按住 D 并同时按下 E、P 再走一步。每段写大写字母组合和固定步数，`-:3` 表示松开全部按键等 3 步。首段等待时用 `--input=-:3,P:1`。默认 `P:1`。游戏自行绑定按键、在最后一步调用 `game.save()`，并在启动时调用 `game.load()` 恢复。脚本通过原生键盘事件和 `game.step()` 驱动一个正常调用 `game.start()` 的游戏。请让游戏启动后及每步结束时的 `scene.userData.trial` 包含可读的纯 JSON 状态。`--fields` 指定要比较的顶层字段，省略时取保存时的所有字段。

如果在 `game.start()` 后立即同步注册 `game.renderer.ready.then(...)`，检查器会等这些回调的同步部分执行完，再读取第 0 步状态。回调中的资源加载及后续 `await` 不在等待范围内。

命令把同一份带观测器的包交给两个 QuickJS 进程。第一个退出后，第二个从本次专用的临时目录读盘，在第 0 步核对恢复结果。即使设置了 `TIDE_SAVE_DIR`，也不会使用正式存档。试跑结束删除临时目录。标准输出为一份 JSON，包含 `buildId`、两个进程的 PID、读写记录、存档字节数、`initial`、`saved`、`restored` 和差异字段。成功要求至少一个所选字段发生变化，且读回后所有所选字段与保存时完全一致。业务目标是否达成还需核对对应字段值。

失败时退出码非零，查看 `phase` 和 `error`。`NO_SAVE` 说明最后一步没有写盘，检查按键和存档时机。`NO_LOAD` 说明新进程未先读到同一存档，检查 `saveKey` 和启动顺序。`RESTORE_MISMATCH` 可按 `differences` 排查漏存或未应用的字段。`MISSING_FIELD` 表示某次观测缺字段。`UNCHANGED` 时请选择能改变状态的操作和字段。

此检查覆盖脚本、Rust 固定步和宿主存储，无窗口、无 GPU、无声音输出。可初始化默认渲染器或显式传入 SDK 渲染器，不能依赖绘制回调推进逻辑或直接调用 GPU 渲染。请另用 `cargo tide play ENTRY.ts --platform desktop` 检查可见窗口和真实交互。回归测试用 `node --test tools/three/native/check-save.test.mjs`。

## 加载资源

[独立 TS 示例](loader.ts) 保留 `new GLTFLoader().loadAsync('reef.glb')`。声明部署时的逻辑路径和本地文件即可。

```sh
node tools/three/native/run.mjs macos tools/three/native/loader.ts --asset=reef.glb=examples/data/reef-crowd.glb
```

`--asset` 可重复传入。Web 将这些文件放在静态服务目录，原生端只读取编入包内的资源。也可直接 `import buffer from './model.glb'` 然后 `loader.parseAsync(buffer, '')`。内置演示模型来自 [自制 GLB](../../../examples/data/reef-crowd.glb)。

- 使用 `game.models.load(bytes)` 的[游戏入口](../../../examples/reef-relay/README.md)支持 GLB 中的二进制 PNG/JPEG 贴图。QuickJS 由 Rust 解码，Web 走浏览器。`.ttf` 和 `.otf` 可作为字节导入后交给 `game.ui.registerFont`。以下为通用 three.js 加载器路径的独立限制。
- [GLB 与动画](../gltf.md) 支持自包含、无外部贴图的 GLB，CPU 执行骨骼和变形目标采样。活动姿态会重新上传相应网格及其颜色贴图。原生 TextureLoader 支持已打包的 PNG、JPEG、WebP 和 GIF 的第一幅全尺寸图。宿主按内容识别 PNG 和 JPEG，复用 GLB 的 Rust 解码器，每张图的 RGBA 数据上限为 256 MiB。还支持 RGBA8 DataTexture。
- [材质与光影](../pbr.md) 支持基础材质、近似 PBR、半球灯、环境光、点光源和一盏带阴影的平行光。金属和高光与 WebGL 有色差。尚未接入法线、金属度、粗糙度和环境贴图。
- 原生宿主提供单画布、单次场景提交、帧回调、尺寸与鼠标移动事件。没有完整 DOM、网络、WebGL 上下文或通用浏览器插件环境。跨端打包会用空实现替代 Stats 和 lil-gui 的调试面板。OrbitControls 可以更新相机，当前原生输入只向场景传递指针移动，未覆盖完整拖拽、滚轮与多点手势。
- 普通变换与标准蒙皮的矩阵传播可由 Rust 完成。大量独立 Mesh 的对象访问、分批和 Raycaster 仍会占用 QuickJS 时间。相同几何体的大批对象可优先尝试 InstancedMesh。原生的 renderer.info 绘制计数来自上一次渲染，回放报告由 Rust 直接采集当前帧。
- 此路径不覆盖透明、材质数组、后处理、任意 ShaderMaterial 或 Three.js WebGPU 节点材质。

## 复现四端对照

需要 Playwright 和本地 Chrome，详见 [浏览器测试](../../../docs/compare.md)。先设置前文所述的 `SIM` 和 `ANDROID_SERIAL`。以下步骤对同一组 bundle 运行正式回放，勿在两次测量之间重打包。

```sh
node tools/three/build.mjs
node tools/three/native/bundle.mjs
cargo build --locked --release -p tide3d-js --bins
TIDE_SCENE=js sh examples/mobile/build-ios.sh
TIDE_SCENE=js TIDE_ANDROID_EMULATOR=1 sh examples/mobile/build-android.sh

node tools/three/native/mac.mjs
node tools/three/native/web.mjs
node examples/mobile/js.mjs ios "$SIM"
node examples/mobile/js.mjs android "$ANDROID_SERIAL"

node tools/three/native/metrics.mjs
node tools/three/native/report.mjs
```

`target/three-native/report.html` 可离线查看。`manifest.json` 保存模块源码和编译后脚本分别对应的 SHA-256。原生端核对发布包内的脚本，Web 核对浏览器收到的响应。比较以 macOS 为参考，度量 640 × 400 全画面各 RGB 通道的平均绝对误差，0 为完全一致。两次截取使用从 0 开始的第 5、35 帧，动画时钟每步推进 1/30 秒。实例拾取场景在没有输入时静止。CPU 时间涵盖脚本、场景同步、渲染编码和提交，预热 6 帧、采样 30 帧。显式 GPU 等待和截图在计时之外。移动数据来自模拟器，不能替代真机测试，也不能用这些时间直接推算帧率。

默认四个官方样例直接提取 upstream HTML 的 module 脚本，固定随机种子，不修改这些源码。另两个场景由 Tide3D 自制。独立复测上游 WebGL2 原版与 WebGPU 适配版时，执行 `node tools/three/prepare.mjs` 和 `node tools/three/smoke.mjs`。这组测试保留调试面板，只替换模块映射。用 `node tools/three/gltf-test.mjs` 核对变形结果，用 `node tools/three/pbr-smoke.mjs` 核对阴影开关及材质差异。

## 本地 HTML 应用的原生兼容性探针

`application.mjs` 是供现有可信应用使用的独立原生测试入口，默认六个场景仍使用上文的轻量宿主。以下命令用本地检出的应用源文件生成临时回放包。运行时需要 64 位环境，首次生成大型场景可能较慢。打包产物含本地应用代码和它引用的资源，仅用于本机测试，请勿提交或分发。

```sh
npm ci --prefix tools/three/native
npm ci --prefix tools/campus
node tools/three/build.mjs
cargo build --release --locked -p tide3d-js --bin tide-js
TIDE_JS_OUT=target/app-probe node tools/three/native/application.mjs ../qiushi-city/game --walk
target/release/tide-js target/app-probe
node tools/three/native/document-test.mjs
cargo test --locked -p tide3d-js --lib
```

- 入口读取 `index.html` 与 `src/main.ts`，将 three 模块映射到 Tide3D。测试包记录原始入口和打包结果的 SHA-256。页面资源必须来自本地，音频导入不读取内容。
- `--walk` 只用于提供对应开发检查接口的《求是之城》。第 2 个回放时刻向窗口派发 Enter 和 W 按键，最后一个时刻释放 W。脚本要求标题状态切换至游戏、坐标实际改变。成功时 `results/macos/entry.json` 中的 `probe` 会记录模式、坐标、位移和渲染器统计。未提供开发检查接口的应用请省略此参数。
- 原生宿主用 LinkeDOM 建立节点、查找元素、分派事件。定时器跟随回放时钟，存储只在本次会话内保留。纹理可使用打包的 WebP 或 Canvas 2D 的常用路径、图像、文字和像素操作。Rust 的 tiny-skia 在 CPU 上绘制纹理。
- 默认从应用的 `src/fonts` 加载 TTF、WOFF2。宿主可通过 `__native.panelFont()` 启用系统字体回退。启用后，macOS 会在 Canvas 2D 请求 Arial 或 sans-serif 时按需读取本机 Arial 和 Arial Bold，字重超过 500 选粗体。已注册的字体优先，中文等字符沿用现有回退。系统字体文件不会进入应用包。支持基本拉丁字偶间距，字形栅格化和排版仍可能与浏览器不同。
- 暂无 CSS 版面和 DOM 叠加层合成。元素尺寸只依据显式尺寸和窗口估算，手势、音频、网络、内联脚本不在回放范围。纹理的文字排版、渐变、合成和路径变换只支持子集。成功运行仅表示通过了实际执行的回放检查，不能证明所有页面或玩法均可用。

## 原生阶段统计

在回放结束后运行 `node tools/three/native/profile.mjs "$TIDE_JS_OUT"/results/*/entry.json`。每步累加各遍计数，再给出预热后的 P50 和 P95。初始化分段、QuickJS 内存快照、局部与世界矩阵回写、蒙皮、批量视锥检测和原生画布上传的定义见[场景树 2.0](../../../docs/scene-tree-2.zh-CN.md)。
