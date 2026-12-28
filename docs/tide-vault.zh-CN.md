# Alpha-2 · 潮汐秘境与独立游戏回归

[架构基线](architecture-rfc-v1.zh-CN.md) · [SDK 用法和边界](../packages/engine/README.md) · [关卡逻辑](../examples/tide-vault/main.ts) · [场景](../examples/tide-vault/ruins.ts) · [角色生成器](../examples/tide-vault/diver.mjs)

## 一份 TS 游戏

同一名潜水员穿过两座岛。收集两枚金色核心，踩蓝色机关，进右侧传送环按 E。第二关在接近红刺前跳起，再进环完成挑战。方向键移动，空格跳跃，R 重玩。触屏左侧拖动，右侧点按跳跃或交互，同时按住即可边走边跳。过关时保存关卡，通关后下次启动从第一关开始。

按[开发环境说明](gameplay-foundations.zh-CN.md)准备宿主，启动相应的模拟器。只执行可信本地代码。移动命令会更新共用的 `dev.tide3d.game` 开发应用。

```sh
cargo tide play examples/tide-vault/main.ts --platform desktop
cargo tide play examples/tide-vault/main.ts --platform web
cargo tide play examples/tide-vault/main.ts --platform ios
cargo tide play examples/tide-vault/main.ts --platform android
```

| 工作线 | 已接入 | 当前限制 |
| --- | --- | --- |
| 模型和角色 | GLB 字节、待机、行走、庆祝、动作淡入淡出、释放 | 模型用节点动画。骨骼鱼另有加载测试。动画混合仍在 JS，原生游戏加载器暂不接收带图片的 GLB |
| 物理和交互 | Rust 固定步箱体、一次性拾取、可重复区域、扫过检测、开门和危险区 | 碰撞为轴对齐盒，角色转向仅改变表现 |
| UI 和音效 | 锚定标签、进度条、游戏提示、Web Audio 与 Rust 音效工作线程 | 位图字体有限。移动端通过运行和交互，扬声器输出未单独测量 |
| 资源和关卡 | 每关独立场景组和缓存、物理句柄和回调解绑、显式资源释放、跨关角色、检查点 | 异步预加载后同步换关。尚未做后台流送、显存预算或通用热重载 |

## 对照的测量边界

游戏入口 131 行，场景 298 行，包含空行和注释，不计 GLB 生成器、类型声明、引擎、平台工具。四端游戏逻辑的适配差异为 0 行。本轮四端脚本 SHA-256 为 `d3ba31cfdf33fd5ba233846485b23430a954d4f90ed1292a9f755f64a0c0030c`。macOS 验证实时窗口，离屏输入和 Chrome 键盘按[路线](../examples/tide-vault/route.json)通过两关。模拟器实际滑动拾取首颗核心。两台手机模拟器都未验证完整通关。

[对照构建](../tools/three/reference/build.mjs)让原版 three.js r188 WebGLRenderer 和 Tide3D 渲染器共享上层 Game、三维对象、GLB、关卡代码和物理语义。Chrome 与系统 WebView 复用浏览器 JS 和 Rust/Wasm 模拟。原生宿主使用 QuickJS 与 Rust 原生模拟。WebGL 对照包有独立摘要。这个实验隔离了部分渲染差异，不能代表用原版生态从零开发同等功能的成本。

```sh
node tools/three/build.mjs
npm test --prefix packages/engine
node --test tools/three/native/game.test.mjs tools/three/native/model-loader.test.mjs tools/three/reference/vault.test.mjs
node tools/three/reference/build.mjs
REFERENCE_READY='Tide3D sample ' sh tools/three/reference/android/run.sh target/reference/game/three.html
TIDE_GAME_SAMPLE=1 TIDE_FRAME_LIMIT=155 cargo tide play examples/tide-vault/main.ts --platform desktop
TIDE_GAME_SAMPLE=1 cargo tide play examples/tide-vault/main.ts --platform ios
TIDE_GAME_SAMPLE=1 cargo tide play examples/tide-vault/main.ts --platform android
```

Chrome 打开 `target/reference/game/tide.html` 或 `three.html`，从控制台读取 `Tide3D sample`。WebView 用[独立开发包](../tools/three/reference/android/README.md)。静止起点播放待机动画，预热 30 个回调后采集 120 个相邻间隔，取最近秩分位数。原生测 Rust 进入绘制的单调时钟，浏览器测 RAF 回调入口。不同宿主有各自的调度与限速。单位为次/秒和毫秒，未测屏幕实际呈现、GPU 硬件耗时或功耗。

| 宿主 | 实际缓冲区 | 平均回调频率 | P50 | P95 | P99 |
| --- | --- | ---: | ---: | ---: | ---: |
| macOS M4 · Metal | 1920×1200 | 68.64 | 14.10 | 18.85 | 20.92 |
| iPhone 16 模拟器 · Metal | 2202×1116 | 51.57 | 16.74 | 25.86 | 51.56 |
| Android 模拟器 · Vulkan | 2400×1080 | 23.47 | 41.45 | 54.04 | 71.93 |
| Android 模拟器 · WebView 149 WebGL | 2400×1080 | 22.77 | 26.60 | 164.50 | 240.50 |
| Chrome · Tide3D WebGPU | 960×600 | 60.00 | 16.70 | 17.40 | 18.00 |
| Chrome · three.js WebGL | 960×600 | 60.01 | 16.70 | 16.90 | 17.10 |

单机开发采样，系统负载未隔离。Android 的 WebView 从首次回调日志到结果日志约 89 秒，120 个间隔仅覆盖约 5.3 秒，预热和日志延迟尚未拆开。原生进程 PSS 约 58 MiB，参考应用及其独立渲染进程合计约 195 MiB，读取时刻不同，未统计系统 GPU 服务。不能按此推断真机性能优势。下一步需固定设备、分辨率、画质、输入与温控，记录冷热启动、实际呈现、CPU/GPU 时间和能耗。

## 外部项目先暴露问题，再决定优先级

以下为首次接入记录。当前按[Alpha-2 研发计划](engine-plan.zh-CN.md#近期优先级)安排，优先验证完整玩法与画面。

保留上游版本和输入摘要，在游戏源码以外写报告。不得用自制场景、固定视图或诊断模式替代原作交互。三项证据的覆盖范围不同。

| 项目 | 本轮证据 | 优先处理 |
| --- | --- | --- |
| [求是之城](https://github.com/jc371115833-cmd/qiushi-city/tree/4e04504aff259f905a7be6004753080e827ae1d7/game) | 浏览器原入口 449 个模块，原版与 Tide3D 默认模式均能进入和移动。工作树保持干净。按既有测试排除 4 个音频导入 | 同尺寸主画布提交频率差距明显。两次默认模式末帧均为 Direct，几何上传 20 次共 3,093,032 字节。先定位重复上传来源和桥接成本，再决定优化路径 |
| [Hillclimb](https://github.com/flawnull/hillclimb/blob/d96aff341aef9ce7e31f3fe7f741f42d114af35a/src/game/renderer/GameRenderer.ts) | 61 个 TS/TSX 文件静态检查。5 个缺失声明涉及 6 处引用。项目依赖 r173，审计工具使用 r180 类型，需运行确认 | 着色器预热 compileAsync 和回退 compile，曝光、阴影类型及上下文释放 |
| [OX Alpha](https://github.com/Imirushik/ox-alpha-3d-game/blob/20e5ca2299e95b0a99a01241e7b14db5e5786836/src/render/post.ts#L271-L285) | 对 21 个 TS 文件检查，排除音频模块。渲染器成员名均有声明，4 处 setRenderTarget 参数不兼容。另以独立场景运行其原始 PostFX 模块，r180 通过，Tide3D 在第一个非空目标抛错 | 实现可采样的离屏色彩和深度、目标切换与恢复，随后验证多遍后处理。单模块通过也不等于游戏通关 |

《求是之城》按既有[原作测试方法](../tools/campus/runtime.md)取每轮 30 个主画布提交间隔。第一轮原版 60.27、Tide3D 21.47 次/秒，第二轮颠倒顺序，分别为 59.27 和 24.24。前两轮画布均为 800×500。第三轮应用动态改变 Tide3D 画布到 720×450，测得 15.67 次/秒，原版 800×500 为 61.43 次/秒。该轮不加入同尺寸比较。画质与输入时钟没有锁定，材质和着色器存在近似项，未证明差距来自某个单独模块。

下面保留最初的接入记录。后续进度、性能和限制见[三款第三方游戏实测](external-games.zh-CN.md)。

安装 `npm ci --prefix tools/campus` 并准备[浏览器工具](compare.md)。将三个已固定版本的本地检出目录放在同一父目录。静态分析只需检出对应项目的 `src` 下 TS/TSX 和 `package.json`，求是之城位于 `game/` 下，原作运行还需本地网页资源。以下测试不会安装第三方游戏依赖或写回上游代码。

```sh
node tools/three/reference/external.mjs ..
node tools/three/reference/post.mjs ../ox-alpha-3d-game
TIDE_REQUIRE_GAME=1 TIDE_JS_OUT=target/reference/city-a node tools/campus/runtime.mjs ../qiushi-city/game three strict
TIDE_REQUIRE_GAME=1 TIDE_JS_OUT=target/reference/city-b node tools/campus/runtime.mjs ../qiushi-city/game strict three
```

静态报告在 `target/reference/external/summary.json`，逐项报告包含源文件和行号。离屏模块探针直接从本地 Git 读取固定版本，浏览器请求只允许本地白名单。检查输出的 `passed` 和 `reason`，探针的退出码只代表是否成功完成测量。
