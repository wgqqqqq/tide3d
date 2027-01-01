# Alpha-2 高画质专项 · 从材质到最终画面

这项工作对应[工程计划](engine-plan.zh-CN.md)中的 Alpha-2，沿用 [RFC v1](architecture-rfc-v1.zh-CN.md) 的平台与材质边界。可以用同一份 [TypeScript 示例](../examples/cinematic-lab/main.ts)在桌面、Web、iOS 和 Android 上切换画质，另用[分项场景](../tools/three/reference/cinematic.js)验证底层输入和组合。专项没有改变 Alpha-1 的验收条件。

## 参考画面怎么形成

参考 HTML 在浏览器中实时绘制。观察其中的渲染代码，可以沿着光的路径理解效果。

1. 天空、太阳方向和环境光决定整体冷暖。材质按位置、法线和湿度改变反射，水洼里能辨认出场景轮廓，粗糙路面的倒影更散。
2. 深度与阴影给出遮挡关系。接触遮蔽压暗物体交界，体积散射让门窗和屋顶缝隙透过的光可见。低分辨率计算后用全分辨率深度引导合成，减少前景轮廓漏光。
3. 相机利用上一帧变换估计运动。在线性高动态范围里提取高光，做多层缩放与模糊，按亮度历史适应曝光。最终再做色调映射、冷暖分色、镜头效果和抗锯齿。若过早把亮度夹到 0 到 1，太阳、发光材质和白墙将很难区分。
4. 雨量、雷电、瞄准、受击等游戏状态会改变参数。场景建模、贴图、光源布局和效果时间曲线由游戏提供。下表列的是引擎可以复用的部分。示例采用原创场景，没有导入参考 HTML 的游戏代码或素材。

## 八类能力

“基础”包括工作区中已存在的 HDR、GTAO 和 SSR 工作。新增能力均按需使用。普通 `renderer.render` 不会自动启用整套后处理。

| 领域 | 基础 | 本次补充 | 边界 |
| --- | --- | --- | --- |
| 1. 受光材质 | PBR、法线贴图、材质节点、显式 ShaderMaterial | `positionNode`、`worldNormalNode`、`emissiveNode`、`directGainNode`、`indirectGainNode`、`planarReflectionNode` | 支持受限的 TSL 表达式。任意 `onBeforeCompile` 字符串替换仍需改写 |
| 2. 方向光与软阴影 | 方向光、点光、聚光灯阴影，默认五点 PCF | `setShadowFilter(sun, 'pcss')` 先查 8 个遮挡样本，再做 16 次比较。`DirectionalDepth` 提供光空间矩阵和可采样距离 | PCSS 仅方向光。`shadow.radius` 限制最大纹素半径，主阴影贴图边长上限 2048。光空间距离另画一遍 |
| 3. 离屏数据 | RGBA8、RGBA16F、受光相机、场景距离和法线材质视图 | 单 ShaderMaterial 同时写 1–4 个同格式颜色附件，渲染纹理 MIP、`textureLod`、`DepthTexture`、`HDRPyramid` 和 `FrameHistory` | PBR 颜色、法线和深度仍按需多遍绘制。设备深度通过额外的不透明绘制写入 FP16 |
| 4. 湿地与局部反射 | 水平矩形平面反射、全局环境、SSR | 镜像相机斜近裁剪，材质间接高光接入镜像，后处理支持干湿遮罩、粗糙度和扰动。`ReflectionProbe` 六向采集，`LocalProbePass` 在盒内校正反射方向并混合 1–5 个探针 | 材质平面反射与同一视图的 `SpotLight.map` 共用投影槽，不能同时开启。局部探针用八面体 HDR 贴图和 MIP 做屏幕合成，未做逐探针 PMREM |
| 5. 空气与遮挡 | 雾、GTAO、场景深度 | `VolumetricFog` 沿视线步进，按高度、局部盒和方向光散射累积，采样光空间遮挡。双附件保存散射与深度，双边上采样 | 每个效果绑定一盏方向光和一个可选局部盒。默认半宽半高、24 步。透明介质和多次散射未求解 |
| 6. 运动与时间采样 | SSR 的相机与物体重投影、FXAA、残影 | `tVelocity`、`MotionBlurPass`、`TemporalAAPass`，8 帧 Halton 抖动、3×3 邻域裁剪和深度拒绝 | 支持的刚体和骨骼等沿用运动跟踪。实例或不支持的布局可能回退到相机运动。自定义顶点变形缺少精确的逐顶点历史 |
| 7. 曝光与成像 | 多尺度 Bloom、Bokeh、ACES、Neutral | `AutoExposurePass` 使用 16×16 中心加权对数亮度和 1×1 适应历史。`FilmPass` 支持 AgX 和 ACES 混合、白平衡、明暗分色、LUT、深度遮挡光晕、镜头污渍、横向光条、锐化、暗角、色差和颗粒 | 光条直接采样 HDR 高光，污渍由游戏提供纹理。受击和瞄准等反馈的时序与美术配方由游戏控制 |
| 8. 多相机与画质控制 | 单主场景合成器、桌面与 Web 离屏 | `CameraLayerPass` 绘制独立前景相机，移动宿主支持离屏受光相机。`DynamicResolution` 按帧间隔调整内部尺寸，独立场景支持轻触 | 前景按自身深度覆盖，不与主场景共用深度。动态分辨率没有 GPU 计时或超分辨率重建 |

## 接入顺序

以下片段假设已有 Tide3D 渲染器、场景、透视相机、方向光和一个位于 Y=0 的水平网格 `water`。完整的灯光、阴影范围、响应尺寸与交互见[子午仪](../examples/cinematic-lab/README.md)。

```ts
import * as T from '@tide3d/three/webgpu';
import { PlanarReflection } from '@tide3d/engine';
import {
  EffectComposer, RenderPass, VolumetricFog, TemporalAAPass, MotionBlurPass,
  AutoExposurePass, UnrealBloomPass, FilmPass, OutputPass,
} from '@tide3d/engine/composer';

renderer.shadowMap.enabled = true;
sun.castShadow = true;
sun.shadow.radius = 8;
T.setShadowFilter(sun, 'pcss');

water.material = new T.MeshStandardNodeMaterial({
  roughness: 0.12,
  metalness: 0.48,
  planarReflectionNode: T.float(0.95),
});
const world = new RenderPass(scene, camera);
world.planarReflection = new PlanarReflection({ width: 7, depth: 28, scale: 0.65 });
const composer = new EffectComposer(renderer);
for (const pass of [
  world, new VolumetricFog(sun), new TemporalAAPass(),
  new MotionBlurPass({ shutter: 0.28 }), new AutoExposurePass(),
  new UnrealBloomPass(new T.Vector2(), 0.25, 0.3, 1),
  new FilmPass({ contrast: 1.1 }), new OutputPass(),
]) composer.addPass(pass);

let last: number | undefined;
renderer.setAnimationLoop((now) => {
  composer.render(last === undefined ? 1 / 60 : Math.max(0, now - last) / 1000);
  last = now;
});
```

- 使用 `MeshStandardNodeMaterial` 或 `MeshBasicNodeMaterial` 时，`positionNode` 返回变形后的局部坐标，受光面、阴影和无光 ID 图可共用表达式。顶点颜色与无纹理的 UV0 可同时使用。顶点阶段不能采样纹理或读取 `frontFacing`。世界法线、附加自发光、直接和间接光增益均为三分量，镜面权重为标量。每段最多 48 条指令，视图共享 128 行 vec4。采样沿用已有材质纹理槽。
- 完全不透明且写深度的场景可用 `new VolumetricFog(sun, {packDepth: true})`。仅当雾是首个效果、没有 SSR 管线且没有其他深度消费者时，线性深度写入 FP16 颜色的 alpha，合成后 alpha 还原为 1。注册第二个深度消费者即分离深度，临时禁用也会保留分离布局。默认关闭。
- 使用后处理湿地时，把 `PlanarReflection` 作为独立步骤放在 `world` 后。`wetness = null` 沿用原镜面，0 为干地，1 为全湿，`wetMap` 取红通道。材质路径用 `world.planarReflection` 与节点权重，避免同一镜面再次叠加。需要 SSR 时另设 `world.pipeline = new T.RenderPipeline(renderer, T.ssr(T.pass(scene, camera)))`，使用相同场景和相机。
- 局部探针放在雾和曝光之前。位置、场景或宿主变化时重新采集。场景内部灯光、物体或材质变化后由作者设置 `probe.needsUpdate = true`。刷新一次需绘制六个方向。必要时在采集期间隐藏反射物。
- 若前景道具应保持清晰，将 `CameraLayerPass` 放在运动模糊后。`FilmPass` 紧挨 `OutputPass` 前，后者只做显示编码。LUT 使用线性 N² × N 纹理，蓝通道切片沿横向排布。太阳的屏幕坐标由作者传给 `sunUV`。`acesMix` 从 0 的 AgX 过渡到 1 的 ACES。传入 `dirtMap` 后用 `dirtStrength` 控制亮部污渍。`streak` 与 `sharpen` 默认均为 0。
- 按需设置 `composer.dynamicResolution = new DynamicResolution({ budgetMs: 20 })`。`render(dt)` 用秒，单独调用 `sample(ms)` 用毫秒，避免同一帧重复采样。默认窗口 30 帧，有迟滞与升档冷却。传入固定目标或调用 `composer.setSize` 后按指定尺寸渲染。

## 缓冲区、失效和释放

| 输入 | 读取约定 |
| --- | --- |
| `target.depthTexture` | 单颜色、单采样、无比较的普通采样器。R 通道为设备深度，近端 0，远端与背景 1。FP16 在远处精度有限，无法直接读取内部 Depth32Float |
| `tViewDepth` 和 `tNormalMaterial` | 在 `ShaderPass.uniforms` 里将所需项设为 `{ value: null }`。前者 A 为线性观察距离，后者 RG 为八面体法线。绘制结束后恢复。主相机要求半浮点目标、透视投影、远裁面不大于 65504 |
| `tVelocity` | 同样按需绑定。XY 为当前 UV 减前一帧 UV，Z 为上一帧距离，负值表示历史无效，W 为当前距离。检查 `composer.motionFallback` |
| `DirectionalDepth.texture` | A 是沿光源相机方向的距离。`matrix` 将世界位置变换到裁剪 XY 和光空间距离 Z。只采集投射阴影的不透明物体 |
| `target.textures[i]` | `WebGLRenderTarget(w, h, { count: 4, type: T.HalfFloatType })` 搭配 `gl_FragData[i]`。创建后、绘制前开启 `generateMipmaps` 和 `LinearMipmapLinearFilter`，后续步骤使用 `textureLod`。禁止同时读写当前附件 |

`FrameHistory.render` 的同步回调接收上一张纹理或 null 和本次写入目标。回调负责完整写入。成功并恢复原目标后交换，异常时丢弃有效状态。更换宿主或尺寸会使旧历史失效。`HDRPyramid` 提供单独的半尺寸缩图链，适合需要逐层处理的自定义效果。

相机、场景、管线、活动步骤或尺寸变化，以及绘制失败会重置相机历史。使用原相机跳切、传送或大幅改变材质时调用 `composer.resetHistory()`。临时禁用 `AfterimagePass` 保留其历史，显式重置会清除。退出时停止循环，释放合成器、自建 Pass、管线、探针、镜面、外部纹理和几何。移除 Pass 不会自动释放它。

## 实现与 RFC 差距

- [材质编译](../packages/three/node-program.js) → [Rust 桥接](../src/app/bridge/three.rs) → [节点执行](../src/driven/nodes.wgsl)和[光照](../src/driven/shading.wgsl)。遵循 RFC 对 TSL 和 NodeMaterial 的优先级。旧 WebGL 着色器注入保留严格错误，迁移时可用节点或显式 ShaderMaterial。
- [离屏校验](../packages/three/target-validation.js)、[原生与 Web 共用附件实现](../packages/three/src/targets.rs)、[缩图](../packages/three/src/targets/pyramid.rs)和[移动宿主](../examples/mobile/src/host.rs)负责平台差异。Rust 核心没有新增对 JS 或 DOM 的依赖。启用游戏手势适配器时不重复派发窗口触摸事件。
- [相机效果](../packages/engine/cinematic.js)、[合成器](../packages/engine/composer.js)、[反射](../packages/engine/effects.js)与[SSR](../packages/three/reflection-pass.js)共享 Three 对象。保留现有命名入口。新增的高层 Pass 是 JS/TS 编排，Rust 侧提供绘制能力。没有提出改变 RFC 分层的要求。

## 验证与复跑

从仓库根目录执行。双端截图程序要求 macOS Metal、可用的 Chrome WebGPU 和已构建的宿主。`CINEMATIC_OUT` 可指定截图目录，默认 `target/cinematic`。

```sh
cargo build --locked --release -p tide3d-js --bin tide-js
node tools/three/build.mjs
node tools/three/sdk-usage.mjs
npm test --prefix packages/engine
node --test packages/three/*.test.mjs tools/three/reference/{targets,targets-native,materials-native,environment-native,pbr-maps,shade-native,vault}.test.mjs tools/three/native/{game,model-loader}.test.mjs
cargo test --locked -p tide3d -p tide3d-world -p tide3d-js -p tide3d-three --features tide3d-three/live-targets --lib
cargo test --locked -p tide3d --lib -- --ignored --test-threads=1
cargo test --locked -p tide3d-three --features live-targets --lib -- --ignored --test-threads=1
cargo test --locked -p tide3d-js --lib -- --ignored --test-threads=1
cargo test --locked -p tide3d --test three_shadows --test three_pbr -- --ignored
node tools/three/reference/cinematic.mjs
node tools/three/reference/hdr-chain.mjs
cargo tide verify alpha-1
```

| 层次 | 本次证据 | 结论边界 |
| --- | --- | --- |
| 类型、逻辑和资源 | TS 用例检查通过，JS 两组 432 和 284 项通过，含 Tide Vault 两关逻辑。Rust 四组库测试 415 项通过，默认忽略的 17 项另行执行通过。阴影 26 项和 PBR 1 项通过 | 包含失败恢复、历史交换、尺寸变化和资源释放。Alpha-1 复验通过 |
| 离屏与浏览器画面 | QuickJS/macOS Metal 离屏与 Chrome 159 WebGPU，640 × 400，各取 32 个指定状态。0–255 通道尺度下，跨端单帧平均绝对误差最大 0.00013281，单通道差最大 1。既有 HDR 链另测 9 个状态 | 比较共享实现的输出。另断言四附件、MIP、深度、LUT、镜面、关闭后恢复、运动和缩放到 320 × 200。没有用参考游戏作像素基准 |
| 交互宿主 | Chrome 暂停、鼠标和空格切换、开启动态分辨率。Android 37.1 模拟器 Vulkan 点按切换并恢复。iPhone 17 Pro 模拟器 iOS 27.3 Metal 确认出图 | 模拟器只验证示例画面和部分输入，未重测最后增加的调色参数。iOS 触控、手机真机、持续帧率、功耗和温升未验证 |
| 独立游戏 | 另有本地 `qiushi-city` 版本 `4e04504` 时执行下方命令。排除四个音频导入，原 three 模式通过，Tide 严格模式遇到 `MeshLambertMaterial #44` 的 `onBeforeCompile`。诊断模式可进入和移动 | 严格兼容未通过。未改动上游游戏，诊断结果不能用于判断完整材质画质 |

```sh
TIDE_REQUIRE_GAME=1 TIDE_JS_OUT=target/city-check node tools/campus/runtime.mjs ../qiushi-city/game three strict
TIDE_REQUIRE_GAME=1 TIDE_JS_OUT=target/city-check node tools/campus/runtime.mjs ../qiushi-city/game diagnostic
```

画面验收使用固定状态，没有测量完整帧吞吐。做性能判断前，应记录设备、后端、内外分辨率、开关、预热、采样边界和完整帧，尤其区分探针刷新帧与复用帧，以及移动模拟器和真机。
