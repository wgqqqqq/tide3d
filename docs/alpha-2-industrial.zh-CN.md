# Alpha-2 工业场景与原版 three.js 对照

对应[实时效果 P0](engine-plan.zh-CN.md#alpha-2-持续-p0--支持高画质-threejs-游戏的实时效果)。本轮回答三个问题。原版能否组合这些效果，Tide3D 画面还差在哪里，在同一台机器上完成这些帧各要多久。

## 先看结果

原版 r188 在同一场景里同时运行 SSR、GTAO、降噪、五级辉光和 ACES。Tide3D 现在也能在一条线性 HDR 链里完成这些步骤。两者差异集中在掠射角的高光、反射边缘和晶体表面。真实 PBR 舱廊的动态机位测试中，原版 WebGPU 更快。两组场景都只给出了可复现的实现和负载，无法界定引擎的理论上限。

- 打开 `target/talos-hdr/index.html`。默认看 2560 × 1600 原版 WebGPU 与 Tide3D Metal。拖动分隔线，点左右标签查看原始 PNG。1280 × 800 档可切换 Tide3D 双端、同数值辉光或各项效果开关。
- `target/talos-hdr/compare.mp4` 左侧为原版，右侧为 Metal。三个镜头各 60 帧，每帧每端 960 × 600。先固定 144 个模拟步，再按每帧两个 1/60 秒的步长更新。180 帧均重新渲染，编码为 6 秒 H.264。误差统计来自无损静帧。
- 默认可玩档与原版的对照仅供看画面取舍。Tide3D 可玩档用独立镜像相机补充屏幕外倒影，按法线和粗糙度扰动湿面，接 GTAO、半分辨率 24 步体积雾、辉光、调色、ACES 和 FXAA。SSR 对照档双方都不开平面反射、体积雾、额外调色、FXAA 和时域累积。

### 如何读画面

[鹰角总监在 PlayStation.Blog 发布的介绍](https://blog.playstation.com/2026/01/16/arknights-endfield-hits-ps5-on-january-22-new-action-rpg-gameplay-details-revealed/)中的[集成工业配图](https://live.staticflickr.com/65535/55032534901_9f3627b737_h.jpg)只用来观察构图和美术。官方没有给出此图的内部渲染尺寸、光照和相机数据。没有把官方图或游戏资源放入场景，也没有对它计算相似度。另可参考[官方 PS5 Pro 画质说明](https://blog.playstation.com/2026/07/15/arknights-endfield-on-ps5-pro-upgraded-pssr-launches-with-version-1-4/)中的运动片段。

[基地](../examples/talos-anchor/main.ts)沿用原有设计，加入维护导轨、装甲切角、散热格、编号、管线、高架支撑、碎石、分层山脊、草甸和黄花。现在能读出机组和地表的大轮廓。近看仍有明显的程序化重复，尤其是崖壁纹理、松树和精炼机外壳。官方场景中的成组生产设备、连接结构、成片植被和远近材质变化丰富得多。远景光照与移动时的细节稳定性也需要继续验证。下一步先用授权的模块化机组和岩壁 PBR 资产替换中景，固定镜头检查辨识度和移动闪烁，再判断阴影级联与时域滤波的收益。

## 固定条件和误差

Apple M4、24 GiB、macOS 27.2.1、Chrome 159.0.8154.113。原版固定为 [three.js 9f7518675](https://github.com/mrdoob/three.js/tree/9f75186752b0f456519e854f49f326e368bfa956)。原版与 Tide3D Web 都用无头 Chrome，原生为 QuickJS 与 Metal 离屏。每个像素在最终显示图上逐通道计算绝对差，再对所有 RGB 通道取平均，量程 0–255。MAE 描述差异大小，不给画质打分。

| 原版 WebGPU 与 Tide3D Metal 的 RGB MAE | 1280 × 800 | 2560 × 1600 |
| --- | ---: | ---: |
| 基地全景 | 2.6075 | 2.6387 |
| 晶簇近景 | 3.3227 | 3.3993 |
| 俯瞰 | 1.7679 | 1.8852 |
| 反应塔 | 1.0370 | 1.0601 |
| 舱廊正面 | 1.2328 | 未测 |
| 舱廊侧视 | 1.6108 | 未测 |

基地全景下方 300 行 MAE 为 5.6036，明显高于全图。原版在水泥上保留更多细碎高光，Tide3D 的 SSR 更弱。平面反射档可辨认塔身和栏杆倒影，但它多画了镜像和遮挡遮罩。1280 × 800 的 22 个状态中，Tide3D Web 与 Metal 的全图 MAE 最大 0.0001。单独切回原配置后，各端相对自己的初始图都没有通道相差超过 2 的像素。

- [基地原版入口](../tools/three/reference/talos-upstream.mjs)复用同一 TS 的建模与模拟，替换绘制函数。天空是 GLSL ShaderMaterial，用原版 WebGL 2 逐机位绘到 FP16 纹理作为背景。其余场景、SSR、GTAO、降噪、辉光与输出均由原版 WebGPU 渲染。该天空的回读开销不进入舱廊计时。
- [基地双端入口](../tools/three/reference/talos-probe.js)在 WebGPU 和 Metal 复用同一个包。核对不含天幕的 92 个网格对象、6,627 个实例或单体、投影和接影数量、镜头、曝光、光源阴影尺寸和效果参数。视角 48°，裁面 0.2–520，曝光 0.96，PCF 阴影 2048²。SSR 步进质量 0.5、距离 12、厚度 0.1、二分细化、模糊质量 2。GTAO 半径 1.2，厚度和尺度均为 1。辉光半径 0.45，阈值 1.1。
- 原版在材质的间接镜面光上下文中按粗糙度取样反射，Tide3D 在着色后近似合成。双方把过滤后的遮蔽乘到线性 HDR 颜色上。这也会压暗直射光和自发光。通用光照接入仍有差距。
- [工业舱廊](../tools/three/reference/hallway-scene.mjs)使用本地固定版本的 `examples/models/gltf/space_ship_hallway.glb`，[yeeyeeman 的 Space Ship Hallway](https://skfb.ly/6SqUF) 采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。模型居中，另设相机、四盏点光和 [Poly Haven Ferndale Studio 04](https://polyhaven.com/a/ferndale_studio_04) 环境光（CC0）。保留 53,400 个三角形、8 个原始 PBR 材质和玻璃。原文件不含图像贴图。GTAO 半径 0.85，辉光阈值 0.75。正面地板区域 MAE 为 2.9778，按原版反射开关选出的 185,725 个受影响像素为 3.7358。
- [UnrealBloomPass.js](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/jsm/postprocessing/UnrealBloomPass.js#L520) 的历史增益为强度的 3 倍。[BloomNode.js](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/jsm/tsl/display/BloomNode.js#L450) 直接乘强度。两边都填 0.18 时，舱廊正面 MAE 为 9.3313，基地为 4.4816。主对照按源码使用 0.54 与 0.18，另保留同数值控制图。
- [WebGL 2 对照](../tools/three/reference/talos-showcase.mjs)的三端都用 Engine 的普通平面反射和颜色处理，禁用湿面法线、GTAO 和体积雾。基地全景 Metal 对 WebGL 2 的 MAE 为 0.2482。此组验证同一套颜色步骤的可移植性。

## 动态舱廊的完成帧吞吐

[计时脚本](../tools/three/reference/hallway-bench.mjs)在同一台 M4 上交替三轮，每轮转动起点 40 帧，遍历同一组 120 个相机位置。1280 × 800 单采样，舱廊全材质与上述 SSR、降噪 GTAO、匹配增益的辉光和 ACES。预热 24 帧，再计 120 帧，最多两帧在途，包含模拟相机、提交、等待与最终队列排空。初始化、截图和回读在计时外。使用 `frameAutoUpdate = false` 和 `updateFrame(1/60)` 推进原版的逻辑帧，并逐帧确认几何绘制，避免缓存复用上一帧。三机位核对图像，浏览器首尾闭环。

| 端 | 完成帧/秒中位数 | 每帧均摊 ms | 帧起点间隔 P50 / P95 / P99 ms | 三次 RSS 范围 MiB |
| --- | ---: | ---: | --- | --- |
| 原版 WebGPU | 135.36 | 7.39 | 7.10 / 8.60 / 9.10 | 177.4–179.0 |
| Tide3D WebGPU | 86.99 | 11.50 | 11.20 / 13.30 / 14.20 | 205.2–209.8 |
| Tide3D Metal 离屏 | 92.88 | 10.77 | 10.84 / 13.16 / 14.22 | 101.1–101.8 |

间隔分位数来自每轮 119 个相邻帧起点，采样点在最旧队列栅栏检查后。RSS 口径不同。Chrome 只取每轮结束时最大的渲染进程，排除独立 GPU 进程。Metal 取进程全程峰值，含启动和读回。不能跨宿主比较内存或从这里推导单独 GPU 用时、窗口刷新率、手机性能。下一步应对这条链做分段计时，分别检查材质重绘、全分辨率着色和队列等待。

## 引擎实现与边界

沿用 [RFC v1](architecture-rfc-v1.zh-CN.md)。TS 仍使用共享的 three.js 对象，Rust 独立入口不依赖 DOM。既有 Rust 图已经能处理 HDR 和输出变换。本轮接通的是 SDK 相机附件、线性颜色和组合接口，不要求变更 RFC。JS 仍编排渲染步骤，尚未将场景提取全部合并为一次原生操作。

- [相机组合接口](../packages/engine/RENDERING.md#共用反射环境遮蔽和景深的相机数据)通过 `RenderPass.pipeline` 获取 [SSR 线性输出](../packages/three/pipeline.js)与当前帧的两张不透明附件。相机原色、法线材质、反射率距离在小场景中各画一次。后续采样复用它们，不代表三种输出由一次几何绘制产生。只需景深时保留原有单遍路径。
- [GTAOPass](../packages/engine/gtao.js)改编自 r188 的 `examples/jsm/tsl/display/GTAONode.js` 和 `depthAwareBlur.js`，保留 [MIT 许可](../packages/engine/THREE-LICENSE.txt)。固定抖动、三个切面、每个方向六步，再做横纵各五点深度感知过滤。背景不提供法线。用原版独立程序核对可见度。
- 附件由所属管线或合成器管理。更换相机、尺寸、图节点或发生绘制错误时使对应历史失效。单帧借用纹理绘制后解绑，外部纹理不覆盖。镜头切换仍用同一相机时显式重置历史。平面反射与调色只在需要时采集，并保留已有渲染目标。其它并行开发的相机能力见[画质专项](alpha-2-cinematic.zh-CN.md)。
- 本轮没有以级联阴影、独立接触阴影、全局光照、角色渲染或整局游戏作为通过项。近景接触变暗来自环境遮蔽。

## 复跑与验证

依赖仓库工具链、本地锁定版本的 three.js、Chrome 和 Playwright。视频另需 FFmpeg 和 libx264。吞吐测试单独运行，避免并发 GPU 负载。

```sh
export THREE_DIR="$HOME/workspace/three.js"
node tools/three/build.mjs
cargo build --locked --release -p tide3d-js --bin tide-js --example offscreen-throughput
node tools/three/sdk-usage.mjs talos-anchor
node --test packages/three/*.test.mjs packages/engine/*.test.mjs tools/three/reference/{targets,targets-native}.test.mjs tools/three/native/game.test.mjs
node tools/three/reference/hdr-chain.mjs
node tools/three/reference/gtao-control.mjs target/hdr-chain
node tools/three/reference/reflection-history.mjs
node tools/three/reference/talos-motion.mjs
node tools/three/reference/talos-compare.mjs all
node tools/three/reference/hallway-control.mjs --bench
node tools/three/reference/talos-compare.mjs gallery
node tools/three/reference/orbit-replay.mjs target/hdr-orbit
cargo tide verify alpha-1
```

- 逻辑与回归共 648 项通过，包含原生目标测试。该测试分别核对 R63 的批量传输 32,424 字节和公开矩阵后的紧凑传输 25,800 字节，前者少 72 次过桥。Alpha-1 验证通过。
- 640 × 400 金属地面小场景的九个状态确认反射可进入后续辉光与散景。亮面外侧的蓝色均值随反射增加 34.625，景深边缘红色变化 38.289。箱底接缝的独立 GTAO 红色均值下降量，原版 28.768，Tide3D 28.680。平坦对照区分别为 0.094 和 0.044。具体坐标见[夹具](../tools/three/reference/hdr-scene.mjs)。
- 官方 `webgl_postprocessing_unreal_bloom`、`webgl_postprocessing_dof` 和 `webgpu_postprocessing_ssr_mirror` 的三端脚本动作均通过，Tide3D 视觉兼容性仍为部分支持。相对旧报告基线 5369cd5，Bloom 全图 MAE 增加 0.0100 至 0.0770，景深持平，SSR 降低约 0.1785。旧基线与当前改动之间还有其它提交，不能据此归因。
- 无头浏览器实跑原版 WebGL 2 与 Tide3D WebGPU 的可玩页面，脚本切换四个机位和效果按键。未验证人工窗口操作或手机真机。
- 独立游戏回放 `replay`、`repair`、`timeout` 在 Web 和 Metal 上通过，最终图 MAE 最大 0.0000013。另用 `TIDE_REQUIRE_GAME=1 TIDE_WALK=1 TIDE_JS_OUT=target/hdr-city node tools/campus/runtime.mjs ../qiushi-city/game three strict` 核对《求是之城》。原版 r180 可进入游戏，Tide3D 严格模式在标题页拒绝材质的 `onBeforeCompile`。基线 3e4a92c 同样失败，未绕过检查。
