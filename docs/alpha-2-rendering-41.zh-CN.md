# Alpha-2 第 41 轮 · 天空、透明线条、物理材质和 TSL

[计划](engine-plan.zh-CN.md) · [上轮](alpha-2-rendering-40.zh-CN.md) · [主图与变体数据](rendering-41/official.json) · [节点专项](rendering-41/node-surfaces.json) · [复跑与看板](../tools/three/official/README.md)

## 结果

32 例中，两条 Tide3D 路径各有 **7 项改善、24 项持平、1 项回退**。按主图等权统计，Web 与 macOS 对原版的误差分别缩小 16.2% 和 16.3%。其中约四分之三的总降幅来自 #15 东京关键帧。改进主要集中在建筑暗部、玻璃、动态连线和地球昼夜交界。

| 主图指标 | WebGPU R40 → R41 | macOS Metal R40 → R41 |
| --- | ---: | ---: |
| RGB MAE 均值 | 0.6452 → 0.5408 | 0.6418 → 0.5374 |
| RGB MAE 中位数 | 0.2762 → 0.2745 | 0.2759 → 0.2743 |
| 任一通道绝对差超过 16 的像素占比均值 | 1.440% → 1.124% | 1.433% → 1.120% |

两条 Tide3D 路径互比的平均 MAE 从 0.0168 变为 0.0170。#21 双端互比误差为 0，对原版却仍有 2.4742。应分别看待跨端一致性和对原版的接近程度。

- **覆盖面**　622 项候选中固定执行 32 项，基线 [R40 e5f12ca](rendering-40/official.json)。[three.js r188](https://github.com/mrdoob/three.js/tree/9f75186752b0f456519e854f49f326e368bfa956) 上游场景模块合计 6,435 行，改动 0 行。三路校验源码摘要，32 张原版主图与 R40 归档逐字节相同。宿主负责模块映射、观测器、输入、资源适配、GUI 和 Stats 替代。#5 固定 DamagedHelmet，#14、#15 在原生打包时展开 Draco。
- **逻辑和窗口**　指定交互 96/96 通过。Apple M4，Chrome 159.0.8154.113，原版 25 例 WebGL 2、7 例 WebGPU。Tide3D Web 全部 WebGPU，macOS 全部 QuickJS + Metal，32/32 逐项检查 `surface=true`、`offscreenFrames=0`。动作覆盖指定回调与场景状态，未穷举 GUI 操作。
- **画面**　96/96 主图有可比输出。两条 Tide3D 路径各有 7 项 API 检查完整、25 项近似，画面均为近似。另有 45 张动作图、27 张效果关闭图和 30 张参数变体图。看板自动化解码全部 198 张官方截图，并核验筛选、放大、分割线和差异图。节点专项另有 15 张图。
- **口径**　固定 768 × 512、随机数、时钟与相机。第 12 步取主图，第 14 步取动作，动画混合取第 104 步。RGB MAE 为三通道平均绝对误差，范围 0–255，越小越接近。按逐例四位小数统计趋势。主图中 Tide3D 相机 23 例为 4× MSAA，9 例为 1×。本次未测 FPS、耗电或移动端。

## 四条 P0

### 天空与大气散射

[可见天空](../packages/three/daylight.js)和 [Rust 环境探针](../src/environment.rs)共用[大气着色函数](../src/atmosphere.wgsl)。透视相机逐像素计算 Rayleigh 与 Mie 散射、吸收、太阳圆盘与云层。`PMREMGenerator.fromScene(sky)` 保存独立快照，首次用于照明时在 GPU 生成 6 个 256 × 256 线性 HDR 面再预过滤。Rust 可以独立构造 `Atmosphere` 与 `Environment::from_atmosphere`。保留原有 TS 用法。

[同步测试](../packages/three/daylight.test.mjs)验证一次快照只传入 112 字节大气参数。背景动画不重传环境图，重新捕获才更新照明。#15 第 12 步的 `environmentMap` 为 `sky-hdr`，当步 `environmentBakes` 为 0。快照不能直接读取全景像素，程序化云采用近似噪声滤波和有限步数的散射积分。

东京的建筑比天空贡献了更多误差。对照 r188，在间接光上加入按材质颜色计算的多次反弹遮蔽补偿，清漆层单独处理镜面遮蔽。保持环境探针不变，逐个改变天空或 AO，并检查参数复原。关闭 AO 的响应覆盖约 13 万像素。

### 透明合成与线条

无纹理单像素 `Line`、`LineLoop`、`LineSegments` 使用原生线段，保留裁剪、端点颜色和活动范围。宽线和带纹理的线保留四边形路径。修正加法混合对后续相机合成的影响，点精灵在距离衰减后保留一像素下限。见[几何与桥接测试](../packages/three/msaa.test.mjs)和[覆盖率读回](../tests/three_msaa.rs)。

#21 第 12 步有 500 个点和 2,775 条动态连线，Tide3D 仍为 3 次绘制，三角形计数由 6,566 降到 1,000，原生线段单列。全图灰度均值从 17.954 变为 16.878，原版为 16.874。斜线和重叠边缘仍有采样差异。#23 点精灵误差从 0.4710 降到 0.4504，#29 粒子从 0.1258 降到 0.0619。流内透明实例保留提交顺序。

### 高级物理材质

[透射路径](../packages/three/PBR.md)在显示变换前捕获当帧场景，基于粗糙度和折射率选择 HDR 层级，双三次采样后在相邻层混合。双面玻璃按需捕获一次背面，支持 `forceSinglePass` 和 `dispersion`。GPU 测试验证折射源随标记移动、色散分离通道、粗糙度扩散高光和背面资源回收。折射源仍为单采样，不包含多层透明物体、HUD 或递归折射。

#12 主图实际厚度为 0，无法单独证明色散有效。宿主增加厚度为 5、折射率为 1.5 的成对画面，只改变色散系数。相对同厚度基线，三路均有超过 4,800 个像素改变。#10 清漆画面持平。#5 头盔为唯一回退，Web 增加 0.0005，Metal 增加 0.0028，保留该记录。

### 通用 TSL Shader

[TSL 表达式](../packages/three/node-program.js)可将 Standard 和 Phong 的颜色、透明度、粗糙度、金属度等输入送入[逐片元程序](../src/driven/nodes.wgsl)。支持 UV0、世界位置、几何法线、相机、时间、动态参数和纹理通道。常量与简单贴图乘法仍可折叠。颜色节点的 alpha 同时参与相机绘制与阴影裁切。每个材质变体最多 48 条指令，每视图 128 个 vec4 行，包含字面量和动态参数。完整相机上传由 6,224 增至 8,384 字节，仅相机变换更新仍为 96 字节。

- **官方地球**　#31 修正独立 Standard Shader 的介质反射与漫反射分配。该例实际为 `nodeShaderMeshes=2`、`nodeProgramMeshes=0`。自定义 UV、凹凸与光照后输出仍受独立着色路径限制。未覆盖任意节点图。
- **独立实测**　[节点场景](../tools/three/reference/node-surfaces.js)用纹理与程序化 UV 遮罩裁切阴影，同时验证 Standard 的表面贴图、UV 和动态参数。640 × 400、4× MSAA，原生使用 Metal 离屏。两种材质都运行片元程序，独立 Shader 绘制数为 0。五种状态的对原版最大 MAE 为 0.0362，Tide3D 两端互比均为 0。关闭投影或受影各改变原版 12,512 个像素、Tide3D 12,515 个像素。专项内容已改变，未与 R40 专项作跨轮排名。

## 局部画质与参数响应

下列区域固定在相同像素坐标，坐标由[看板脚本](../tools/three/official/report.mjs)和机器记录中的 `focus` 给出。局部比较不改变全图均值。

| 主图局部 | Web R40 → R41 | Metal R40 → R41 |
| --- | ---: | ---: |
| #15 天空 | 0.4060 → 0.0196 | 0.4060 → 0.0196 |
| #15 建筑 | 9.6596 → 2.5805 | 9.5307 → 2.4613 |
| #12 玻璃 | 2.4629 → 0.9458 | 2.4772 → 0.9635 |
| #21 线段 | 13.7123 → 12.3787 | 13.7123 → 12.3787 |
| #29 圆形边缘 | 0.0484 → 0.0425 | 0.0484 → 0.0425 |
| #31 昼夜交界 | 2.8066 → 2.4066 | 2.8071 → 2.3869 |

同一路径改变参数后，任一 RGB 通道变化超过 2 的像素计入响应。除色散与厚度 5 的无色散图比较外，均与同路径主图比较。最后两列是变体图对同参数原版图的误差。

| 参数变体 | 原版响应 | Web 响应 | Metal 响应 | Web MAE | Metal MAE |
| --- | ---: | ---: | ---: | ---: | ---: |
| #15 晴空 | 11,073 | 11,430 | 11,430 | 1.2167 | 1.1602 |
| #15 气溶胶 | 257,268 | 257,277 | 257,277 | 1.2977 | 1.2412 |
| #15 云层移动 | 18,590 | 19,121 | 19,121 | 1.2426 | 1.1860 |
| #15 关闭 AO | 130,001 | 130,017 | 130,011 | 1.3863 | 1.3066 |
| #12 粗糙度 0.45 | 26,380 | 26,448 | 26,466 | 1.1315 | 1.1569 |
| #12 厚度 5 | 18,946 | 18,912 | 18,938 | 1.1787 | 1.2032 |
| #12 色散 5 | 4,966 | 4,826 | 4,864 | 1.1791 | 1.2035 |

## 逐例主图

每行链接到固定修订的官方模块。采样列为两条 Tide3D 路径相机的实际采样数。

| 编号 | 上游示例 | 采样 | Web R40 → R41 | Metal R40 → R41 | R41 Web ↔ Metal |
| ---: | --- | ---: | ---: | ---: | ---: |
| 1 | [纹理立方体](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_geometry_cube.html) | 4× | 0.0024 → 0.0024 | 0.0024 → 0.0024 | 0.0000 |
| 2 | [实例拾取](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_instancing_raycast.html) | 4× | 0.2575 → 0.2575 | 0.2575 → 0.2575 | 0.0000 |
| 3 | [透视拾取](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_interactive_cubes.html) | 4× | 0.9403 → 0.9403 | 0.9403 → 0.9403 | 0.0000 |
| 4 | [正交拾取](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_interactive_cubes_ortho.html) | 4× | 1.4971 → 1.4971 | 1.4971 → 1.4971 | 0.0000 |
| 5 | [模型和环境光](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_loader_gltf.html) | 4× | 1.1451 → 1.1456 | 1.1661 → 1.1689 | 0.0795 |
| 6 | [骨骼动画混合](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_animation_skinning_blending.html) | 4× | 0.1399 → 0.1399 | 0.1399 → 0.1399 | 0.0004 |
| 7 | [聚光灯与阴影](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_lights_spotlight.html) | 4× | 0.1582 → 0.1582 | 0.1591 → 0.1591 | 0.0011 |
| 8 | [WebGL 离屏渲染](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_rtt.html) | 1× | 0.0062 → 0.0062 | 0.0062 → 0.0062 | 0.0000 |
| 9 | [HDR 环境反射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_envmaps_hdr.html) | 1× | 0.0376 → 0.0376 | 0.0376 → 0.0376 | 0.0000 |
| 10 | [双层清漆](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_physical_clearcoat.html) | 4× | 0.1755 → 0.1755 | 0.1759 → 0.1759 | 0.0739 |
| 11 | [多尺度泛光](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_postprocessing_unreal_bloom.html) | 1× | 0.0781 → 0.0781 | 0.0781 → 0.0781 | 0.0000 |
| 12 | [玻璃透射与折射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_physical_transmission.html) | 4× | 1.4629 → 1.1732 | 1.4868 → 1.1978 | 0.0748 |
| 13 | [实例法线](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_instancing_performance.html) | 4× | 1.5490 → 1.5490 | 1.5490 → 1.5490 | 0.0000 |
| 14 | [骨骼逆向运动学](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_animation_skinning_ik.html) | 4× | 0.2948 → 0.2914 | 0.2943 → 0.2910 | 0.0016 |
| 15 | [东京关键帧](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_animation_keyframes.html) | 4× | 3.7847 → 1.2408 | 3.7289 → 1.1843 | 0.0888 |
| 16 | [法线与后处理](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_normalmap.html) | 1× | 0.1347 → 0.1347 | 0.1080 → 0.1080 | 0.0513 |
| 17 | [纹理过滤](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_texture_filters.html) | 4× | 0.0836 → 0.0836 | 0.0285 → 0.0285 | 0.0796 |
| 18 | [双点光阴影](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_shadowmap_pointlight.html) | 4× | 0.4803 → 0.4803 | 0.4803 → 0.4803 | 0.0000 |
| 19 | [精灵与 HUD](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_sprites.html) | 1× | 0.0701 → 0.0701 | 0.0306 → 0.0306 | 0.0422 |
| 20 | [局部裁剪](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_clipping.html) | 4× | 0.0594 → 0.0594 | 0.0594 → 0.0594 | 0.0000 |
| 21 | [动态连线](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_buffergeometry_drawrange.html) | 4× | 2.7779 → 2.4742 | 2.7779 → 2.4742 | 0.0000 |
| 22 | [动态实例](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_instancing_dynamic.html) | 4× | 1.1520 → 1.1520 | 1.1519 → 1.1519 | 0.0001 |
| 23 | [点精灵](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_points_sprites.html) | 1× | 0.4710 → 0.4504 | 0.4710 → 0.4504 | 0.0001 |
| 24 | [地形拾取](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_geometry_terrain_raycast.html) | 4× | 0.1879 → 0.1879 | 0.2096 → 0.2096 | 0.0269 |
| 25 | [TSL 实例](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_tsl_instancing.html) | 4× | 0.8173 → 0.8173 | 0.8173 → 0.8173 | 0.0000 |
| 26 | [立方体反射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_materials_basic.html) | 1× | 0.2554 → 0.2554 | 0.2554 → 0.2554 | 0.0000 |
| 27 | [WebGPU 离屏渲染](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_rtt.html) | 1× | 0.0078 → 0.0078 | 0.0079 → 0.0079 | 0.0002 |
| 28 | [动态灯光](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_lights_dynamic.html) | 4× | 0.8635 → 0.8635 | 0.8635 → 0.8635 | 0.0000 |
| 29 | [GPU 粒子](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_compute_particles.html) | 4× | 0.1258 → 0.0619 | 0.1258 → 0.0619 | 0.0000 |
| 30 | [实例蒙皮与景深](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_skinning_instancing.html) | 4× | 0.5861 → 0.5861 | 0.5861 → 0.5861 | 0.0000 |
| 31 | [TSL 地球](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_tsl_earth.html) | 1× | 0.7375 → 0.6236 | 0.7387 → 0.6197 | 0.0247 |
| 32 | [绘制指令组](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_performance_renderbundle.html) | 4× | 0.3058 → 0.3058 | 0.3058 → 0.3058 | 0.0000 |

## 验证与复现

[对照脚本说明](../tools/three/official/README.md)包含三路采集、离线看板和自动检查步骤。看板保留 32 项的主图和交互，#11 的泛光控制、#12 的玻璃控制和 #15 的天空与 AO 控制独立切换。展开分割视图可在 7 个示例中选择 8 个固定区域，查看原图和四倍 RGB 绝对差。完整 PNG 和内嵌图像的 HTML 在运行目录生成，仓库只保存数据与生成工具。

首次采集后，Chrome 更新进程继承了浏览器的输出管道，导致采集脚本没有退出。结果均已落盘。修复命令行退出流程后，在独立目录重新运行原版和 Web 两组，均正常退出。Tide3D Web 的 66 张图全部逐字节相同。原版 #14 主图有 8 个像素变化，动作图有 2 个，其余 64 张相同。看板保留与上轮原版主图一致的首批数据。

- **Rust**　四库 170 + 50 + 26 + 75 = 321 项全过。额外通过 GPU 资源回收 1 项，光照、阴影和折射 10 项，平面流和常驻实例 8 项，MSAA 2 项，材质与 PBR 2 项。格式、库和本轮变更的 GPU 测试 Clippy 通过。
- **JS 与 SDK**　严格 JS 550 项全过，无跳过。包括生产打包边界。另验收 42 个示例的 SDK 用法、严格 TypeScript 消费端、预制体和叠层 GPU、渲染器及文档宿主。HDR 输出专项与 `cargo tide verify alpha-1` 通过。
- **架构边界**　沿用 RFC v1。TS 提交参数、纹理引用与紧凑节点记录，Rust 和 GPU 拥有探针预过滤、光照与光栅状态。无新增题材专用 API 或 RFC 偏离。该批结果只涵盖被测节点、材质组合和指定交互。

沿用[第 38 轮基础命令](alpha-2-rendering.zh-CN.md#验证与复现)，先构建 Web SDK 和 release 宿主，再执行以下补充检查。

```sh
node --unhandled-rejections=strict --test --test-concurrency=4 \
  packages/engine/*.test.mjs packages/engine/test.mjs packages/three/*.test.mjs \
  tools/three/native/game.test.mjs tools/three/reference/{trade,logistics,settlement,vault,traffic,freighters}.test.mjs \
  examples/nightport/operations.test.mjs examples/relay-battery/relay.test.mjs \
  tools/three/native/{model-loader,check-save}.test.mjs \
  tools/three/reference/{targets,shader-inputs,pbr-maps,hill,environment-native}.test.mjs tools/three/sky-test.mjs
cargo test --locked -p tide3d --test three_shadows -- --ignored --test-threads=1
cargo test --locked -p tide3d --test three_msaa --test three_materials --test three_pbr --test planar_stream -- --include-ignored --test-threads=1
node tools/three/reference/hdr-output.mjs
node tools/three/sdk-usage.mjs
cargo tide verify alpha-1
```
