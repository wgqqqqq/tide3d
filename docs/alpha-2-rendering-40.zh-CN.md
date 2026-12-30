# Alpha-2 第 40 轮 · 三路渲染对照

[研发计划](engine-plan.zh-CN.md) · [R39 基线](alpha-2-visual.zh-CN.md) · [32 项记录](rendering-40/official.json) · [节点专项](rendering-40/node-surfaces.json) · [看板复跑](../tools/three/official/README.md)

## 结论

在 Apple M4 上重跑 32 个优先示例。Web 和 Metal 对原版的主图平均误差均下降约 55%。按同一例比较，两端各有 17 项下降、15 项持平、0 项升高。改善最大的是粒子覆盖、室内实例与立方体反射。东京建筑的暗面和动态连线仍有可见偏差。

| 主图指标 | Web R39 → R40 | macOS R39 → R40 |
| --- | ---: | ---: |
| RGB MAE 均值 | 1.4186 → 0.6452 | 1.4152 → 0.6418 |
| RGB MAE 中位数 | 0.7893 → 0.2762 | 0.7899 → 0.2759 |
| 任一通道绝对差超过 16 的平均像素占比 | 3.130% → 1.440% | 3.125% → 1.433% |

两条 Tide 路径之间的主图平均 MAE 为 0.0168，上轮为 0.0167。双端接近的图像仍可能有共同偏差。比如 #21 在两端的主图误差均为 2.7779，互相比为 0.0000。

- **范围**　固定 [three.js r188](https://github.com/mrdoob/three.js/tree/9f75186752b0f456519e854f49f326e368bfa956) 和 R39 的 `c44b4a8`。622 项候选中执行 32 项。上游场景模块 6,435 行，业务改动 0 行。32 张原版主图与上轮归档逐字节相同。
- **宿主**　Chrome 159.0.8154.113 上原版 25 项用 WebGL 2、7 项用 WebGPU，Tide3D Web 全部用 WebGPU。QuickJS + Metal 全部使用原生窗口，逐项检查 `surface=true`、`offscreenFrames=0`。浏览器替换模块映射。原生打包模块和资源，适配 Stats、GUI、Inspector 及指定输入。#5 固定 DamagedHelmet，#14、#15 原生 Draco 在打包时展开。
- **行为与画面**　96/96 组主图和指定交互通过。每条 Tide 路径的 API 检查 7 项完整、25 项近似，画面 32 项均标为近似。看板有 96 张主图、45 张动作后截图、27 张关闭效果截图及 9 张泛光变体，总计 177 张。节点专项另计 15 张。
- **口径**　768 × 512，固定随机数、时钟和相机。第 12 步取主图，动作在第 14 步核对，混合动画取第 104 步。RGB MAE 为 8 位颜色三个通道的平均绝对差，越小越接近。按主图逐例等权，趋势以四位小数为准。没有用单帧结果推算 FPS、时序稳定性或移动设备表现。

## 四条 P0 的证据与限制

### 多采样与透明覆盖

画布默认 1×，`antialias: true` 或 `samples: 4` 开启 4×。离屏目标独立决定采样。主图相机实际有 23 项 4×、9 项 1×。单采样不使用依赖四路深度样本的 Hi-Z 路径。阴影贴图、玻璃的折射源与独立画布全屏着色器仍使用单采样。

- #29 保留 20 万粒子、两次指针命中与两步模拟的四次计算调用。`shapeCircle()` 配合 `alphaToCoverage` 用屏幕导数和硬件样本掩码处理圆周。两端误差超过 16 的像素从 32.415% 减至 0.189%。主图 MAE 为 0.1258，动作后为 0.1252。
- [GPU 读回](../tests/three_msaa.rs)交替绘制 1×、4×、1×、4×，斜边部分覆盖像素分别为 0、64、0、64。黑底半透明白色单独混合、单独开覆盖、同时开启的中心通道值约为 128、128、64。[常驻实例测试](../tests/planar_stream/resident.rs)核对同一半透明输入的 CPU 和 GPU 提交截图，改变透明度后要求输出改变，GPU 数据没有 CPU 副本。
- 透明流使用对象排序键，流内保留实例顺序。#21 的点线仍由四边形展开，线宽和覆盖存在差异。#13 以三角形朝向决定正反面，仍有实例边界和明暗误差。

### 环境光照与反射

[原始立方体和预滤波](../src/environment.rs)分开存储。天空、Basic 镜面使用源图及普通 Mip。PBR 首次需要时用 [GPU 预滤波](../src/environment.wgsl)构建粗糙度对应的 GGX 辐射度与余弦加权漫反射。源图更新会失效重建，旋转或强度更新复用已有数据。#9 的 HDR 立方体快照与背景核对版本与内容后可共用源图。#26 检查 500 个反射球，超出 16 的像素占比由 8.715% 降至 0.105%。

沿用 R39 局部矩形，#10 清漆球区域 Web 从 2.0630 降至 0.4011，Metal 从 2.0635 降至 0.4022。#12 玻璃区域仍为 2.4629 / 2.4772，屏内取不透明场景，递归玻璃和透明层没有进入折射源。#22 的室内 HDR 探针和 #14 动态镜球使用简化的 CPU 捕获，缺少完整阴影和自定义 Shader。大于每面 512² 的输入及与玻璃共用的 HDR 背景走全景图路径。详见 [PBR 支持范围](../packages/three/PBR.md)。

### TSL 材质与阴影融合

[表面节点](../packages/three/node-surfaces.js)将能表达为原生通道的 Standard、Phong 节点接入现有材质、投影、受影及镂空测试。Standard 同时使用环境光。#25 和 #31 仍走自定义着色器，原例本身不能证明该能力。逐片元图要求当前无法执行的环境光或阴影组合时报告限制。

[独立专项](../tools/three/reference/node-surfaces.js)用一块有透明开孔的 Phong 面板和使用法线、金属度、粗糙度节点的 Standard 接收面，640 × 400，4× MSAA，原版和 Tide Web 使用 WebGPU，原生使用 QuickJS + Metal **离屏**。关闭投影或受影均有 14,183 个像素变化超过 2，移除环境或改变颜色 uniform 均有 197,400 个。三路变化计数一致。五个状态下 Tide 两端 MAE 均为 0，任一端对原版最大为 0.0173。

### HDR 后处理与泛光

[合成器](../packages/engine/RENDERING.md#threejs-多-pass-后处理)按线性亮度提取高光，五层分别执行有限高斯核，保留末端单独的采样。复用首层横向缓冲做半分辨率混合，再叠回线性全图，按需合并最终显示变换。`bloomTintColors` 可逐层调整，支持 Neutral、ACES 和关闭色调映射。默认合成器的场景目标为单采样。显示为 sRGB，未测试 HDR 显示器。

| #11 同一帧的状态 | Web 对原版 | Metal 对原版 |
| --- | ---: | ---: |
| 上游默认参数 | 0.0781 | 0.0781 |
| 关闭泛光 | 0.0347 | 0.0347 |
| 阈值 0.25 | 0.1306 | 0.1306 |
| 半径 0.8 和五层着色 | 0.0618 | 0.0618 |
| Neutral，曝光 0.8 | 0.0751 | 0.0751 |

各变体都验证参数及相对主图的非零响应，并在捕获后恢复。另跑[曝光色块](../tools/three/reference/hdr-output.mjs)，黑场、低曝光、正常、高曝光和泛光五组采样在两端对原版最大通道差均为 0。

## 逐例主图

采样数读取 Tide3D 相机绘制记录。最后一列是 R40 两端直接比较。示例名称链接到上游固定修订。

| 编号 | 示例 | 采样 | Web R39 → R40 | Metal R39 → R40 | Web ↔ Metal |
| ---: | --- | ---: | ---: | ---: | ---: |
| 1 | [纹理立方体](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_geometry_cube.html) | 4× | 0.0024 → 0.0024 | 0.0024 → 0.0024 | 0.0000 |
| 2 | [实例拾取](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_instancing_raycast.html) | 4× | 0.2575 → 0.2575 | 0.2575 → 0.2575 | 0.0000 |
| 3 | [透视拾取](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_interactive_cubes.html) | 4× | 0.9403 → 0.9403 | 0.9403 → 0.9403 | 0.0000 |
| 4 | [正交拾取](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_interactive_cubes_ortho.html) | 4× | 1.4971 → 1.4971 | 1.4971 → 1.4971 | 0.0000 |
| 5 | [模型和环境光](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_loader_gltf.html) | 4× | 1.9795 → 1.1451 | 1.9967 → 1.1661 | 0.0794 |
| 6 | [骨骼动画混合](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_animation_skinning_blending.html) | 4× | 0.1399 → 0.1399 | 0.1399 → 0.1399 | 0.0004 |
| 7 | [聚光灯与阴影](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_lights_spotlight.html) | 4× | 0.1582 → 0.1582 | 0.1591 → 0.1591 | 0.0011 |
| 8 | [WebGL 离屏渲染](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_rtt.html) | 1× | 0.2344 → 0.0062 | 0.2344 → 0.0062 | 0.0000 |
| 9 | [HDR 环境反射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_envmaps_hdr.html) | 1× | 1.6923 → 0.0376 | 1.6923 → 0.0376 | 0.0000 |
| 10 | [双层清漆](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_physical_clearcoat.html) | 4× | 2.1676 → 0.1755 | 2.1678 → 0.1759 | 0.0739 |
| 11 | [多尺度泛光](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_postprocessing_unreal_bloom.html) | 1× | 1.4888 → 0.0781 | 1.4888 → 0.0781 | 0.0000 |
| 12 | [玻璃透射与折射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_physical_transmission.html) | 4× | 1.4758 → 1.4629 | 1.4997 → 1.4868 | 0.0746 |
| 13 | [实例法线](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_instancing_performance.html) | 4× | 2.3550 → 1.5490 | 2.3550 → 1.5490 | 0.0000 |
| 14 | [骨骼逆向运动学](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_animation_skinning_ik.html) | 4× | 0.3049 → 0.2948 | 0.3045 → 0.2943 | 0.0016 |
| 15 | [东京关键帧](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_animation_keyframes.html) | 4× | 4.4804 → 3.7847 | 4.4259 → 3.7289 | 0.0802 |
| 16 | [法线与后处理](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_normalmap.html) | 1× | 0.1443 → 0.1347 | 0.1193 → 0.1080 | 0.0513 |
| 17 | [纹理过滤](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_texture_filters.html) | 4× | 0.0836 → 0.0836 | 0.0285 → 0.0285 | 0.0796 |
| 18 | [双点光阴影](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_shadowmap_pointlight.html) | 4× | 0.4803 → 0.4803 | 0.4803 → 0.4803 | 0.0000 |
| 19 | [精灵与 HUD](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_sprites.html) | 1× | 0.0704 → 0.0701 | 0.0312 → 0.0306 | 0.0422 |
| 20 | [局部裁剪](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_clipping.html) | 4× | 0.0594 → 0.0594 | 0.0594 → 0.0594 | 0.0000 |
| 21 | [动态连线](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_buffergeometry_drawrange.html) | 4× | 3.1085 → 2.7779 | 3.1085 → 2.7779 | 0.0000 |
| 22 | [动态实例](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_instancing_dynamic.html) | 4× | 4.8857 → 1.1520 | 4.8858 → 1.1519 | 0.0001 |
| 23 | [点精灵](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_points_sprites.html) | 1× | 1.4482 → 0.4710 | 1.4482 → 0.4710 | 0.0001 |
| 24 | [地形拾取](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_geometry_terrain_raycast.html) | 4× | 0.1879 → 0.1879 | 0.2096 → 0.2096 | 0.0269 |
| 25 | [TSL 实例](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_tsl_instancing.html) | 4× | 0.8173 → 0.8173 | 0.8173 → 0.8173 | 0.0000 |
| 26 | [立方体反射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_materials_basic.html) | 1× | 3.6902 → 0.2554 | 3.6902 → 0.2554 | 0.0000 |
| 27 | [WebGPU 离屏渲染](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_rtt.html) | 1× | 0.0078 → 0.0078 | 0.0079 → 0.0079 | 0.0002 |
| 28 | [动态灯光](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_lights_dynamic.html) | 4× | 0.8635 → 0.8635 | 0.8635 → 0.8635 | 0.0000 |
| 29 | [GPU 粒子](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_compute_particles.html) | 4× | 8.7219 → 0.1258 | 8.7219 → 0.1258 | 0.0000 |
| 30 | [实例蒙皮与景深](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_skinning_instancing.html) | 4× | 0.5861 → 0.5861 | 0.5861 → 0.5861 | 0.0000 |
| 31 | [TSL 地球](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_tsl_earth.html) | 1× | 0.7613 → 0.7375 | 0.7626 → 0.7387 | 0.0249 |
| 32 | [绘制指令组](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_performance_renderbundle.html) | 4× | 0.3058 → 0.3058 | 0.3058 → 0.3058 | 0.0000 |

## 验证与复现

[官方示例与离线看板](../tools/three/official/README.md)列出构建、三路采集和看板生成命令。`verify.mjs` 验证窗口状态、三路主图、动作、变体、所有切换图片解码、目录与趋势筛选、分割视图和差异图。报告保留上游摘要、参数、各组误差与状态。完整 PNG 和内嵌图像的 HTML 在运行目录生成。

Rust 四个库 168 + 50 + 26 + 75 = 319 项，严格 JS 539 项，均无跳过。额外通过 GPU 资源回收 1 项、多光与阴影 8 项、常驻实例与平面流 8 项、MSAA 2 项、材质与 PBR 2 项。SDK 使用检查覆盖 42 个示例，严格 TypeScript 消费端、生产包边界、预制体和叠层 GPU、渲染器与文档宿主均通过。格式、Clippy 和 `cargo tide verify alpha-1` 通过。

沿用[第 38 轮的基础命令](alpha-2-rendering.zh-CN.md#验证与复现)。以下为本轮严格 JS 和补充检查，GPU 测试需可用适配器，QuickJS 测试需先编译 release 宿主和 Web SDK。

```sh
node --unhandled-rejections=strict --test --test-concurrency=4 \
  packages/engine/*.test.mjs packages/engine/test.mjs packages/three/*.test.mjs \
  tools/three/native/game.test.mjs tools/three/reference/{trade,logistics,settlement,vault,traffic,freighters}.test.mjs \
  examples/nightport/operations.test.mjs examples/relay-battery/relay.test.mjs \
  tools/three/native/{model-loader,check-save}.test.mjs tools/three/reference/{targets,shader-inputs,pbr-maps,environment-native}.test.mjs \
  tools/three/sky-test.mjs
cargo test --locked -p tide3d --test three_msaa --test three_materials --test three_pbr --test planar_stream -- --include-ignored --test-threads=1
node tools/three/reference/hdr-output.mjs
```
