# Alpha-2 第 42 轮 · 几何覆盖、多层折射、TSL 与光照后处理

[计划](engine-plan.zh-CN.md) · [上轮](alpha-2-rendering-41.zh-CN.md) · [逐项数据](rendering-42/official.json) · [节点专项](rendering-42/node-surfaces.json) · [三路复跑与看板](../tools/three/official/README.md)

## 结论

原有 32 项中，Web 和 Metal 各有 **18 项改善、14 项持平、0 项回退**。对原版的主图平均 RGB MAE 分别下降 **48.8% 和 49.1%**。最大变化来自 #21 动态连线、#13 实例法线和 #4 正交拾取。新增 16 项单列为首次测量。原版的首批 32 张主图与 R41 归档逐字节相同。

| 主图与原版比较 | Web R41 → R42 | Metal R41 → R42 | 第二批 Web | 第二批 Metal |
| --- | ---: | ---: | ---: | ---: |
| 样例数 | 32 | 32 | 16 | 16 |
| RGB MAE 均值 | 0.5408 → 0.2769 | 0.5374 → 0.2733 | 0.1233 | 0.1200 |
| 任一通道差值超过 16 的像素占比均值 | 1.124% → 0.357% | 1.120% → 0.352% | 0.169% | 0.168% |

- **来源**　基线 [ffdf1cc](rendering-41/official.json)，上游 [three.js r188](https://github.com/mrdoob/three.js/tree/9f75186752b0f456519e854f49f326e368bfa956)。622 项候选中执行 48 项。原有 6,435 行加新增 2,313 行，**8,748 行场景模块改动 0 行**。三路逐例核验源码摘要。宿主负责导入映射、资源、固定时钟、输入与观察器，原生替代 GUI 和 Stats，#5 选择固定头盔，打包时按需展开 Draco。行数仅指被提取的场景模块。
- **逻辑**　指定交互 144/144 通过。包括指针、旋转、动画姿态、状态变化和选定控件。未穷举 GUI、资产组合和长时间运行。#48 首次对照发现浏览器在模型就绪前多走了一次零时刻的自动旋转。原生同步执行就绪探测后重采 #5 和 #48，沿用原有矩阵校验。
- **渲染**　144/144 主图可比。另有 93 张动作图、51 张关闭效果图、36 张参数图，共 324 张。每条 Tide3D 路径各有 7 项 API 检查完整、41 项近似。主图 RGB 逐像素一致的只有 #44，其余 47 项保留近似标记。没有据此将任一示例标为所有维度完整。
- **宿主**　Apple M4、macOS 27.2.1、Chrome 159.0.8154.113。原版 41 个 WebGL 2 和 7 个 WebGPU。Tide3D Web 全部 WebGPU，macOS 全部 QuickJS + Metal。原生 48/48 真实窗口满足 `surface=true`、`offscreenFrames=0`。独立节点专项另用离屏 Metal。
- **画质口径**　固定 768 × 512、随机序列、镜头和时钟。主图第 12 步，动作第 14 步，混合动画第 104 步。先核对相机、投影、尺寸和步数，再按 RGB 三通道平均绝对误差（0–255）计算，越低越接近。每个示例等权，趋势按四位小数统计。全部 48 项的 Web / Metal 对原版均值为 0.2257 / 0.2222，两端互比均值为 0.0185。未测帧率、功耗和移动端。

## 四条 P0 和剩余差异

### 1. 几何精度与光栅覆盖

[光栅管线](../src/driven/raster.rs)对使用内置材质的 WebGL 兼容 4× 相机按左下原点排列样本，修正绕序和导数方向。硬件 resolve 后由 [GPU 翻转](../src/driven/raster/origin.rs)恢复图像方向，无 CPU 读回。每次适用时增加一次全屏绘制和一张单采样同格式附件，768 × 512 RGBA8 约 1.5 MiB。WebGPU、单采样和混合自定义着色器仍用原生方向。观察 `renderer.info.tide.sampleOrigin` 和 `samples`。主图 30 项为 4×，18 项为 1×。

修复法线插值、平面着色、索引与线框，以及线和点的位置形变。#21 线段区域的 Web MAE 从 12.3787 降至 0.1414，任一通道差超过 16 的占比从 33.233% 降至 0.220%。#13 法线区域从 2.8142 降至 0.0409。新增 #33–36 检查索引、形变和线框。其他硬件的采样位置、宽线连接与虚线仍需单独验证。

### 2. 物理材质与多层透明折射

[折射路径](../packages/three/PBR.md)以两张 HDR 目标交替存放前序结果，最多四批由远到近合成。超出时较远批次共享输入，保留最近三批的独立输入。`renderer.info.tide.transmissionBatches` 报告提交批数。普通透明物、自定义着色器、同一实例批内部不参与额外折射。物体相交时按对象排序不能保证逐像素前后关系。

#48 的盘和罩实际提交两批。关闭透射后，Web / Metal 主图相对自身变化 12.0098 / 11.9823。对原版全图误差为 0.7194 / 0.7564，**器皿区域为 3.1911 / 3.2251**。差异集中在玻璃轮廓、重叠物体和高光。#12 主图仍为 1.1679 / 1.1925。背景模糊在 GPU 上单独生成，保留独立 GGX 探针。#37–38 补齐立方图的 Phong 乘法混合与零反射率，RGBA8 直接上传上限提高到每面 1024，HDR 仍为 512。#37 两端互比 0.1339，仍有采样差异。

### 3. 通用 TSL 与自定义 Shader

[节点程序](../packages/three/node-program.js)扩展局部变量、分量写入、`positionLocal`、MaterialX 标量及向量分形噪声、片元遮罩。按 r188 区分 WebGL 节点深度材质和 WebGPU 阴影遮罩。#41 实际使用两个表面程序，投影区域为 0.2909 / 0.2910。#42 用节点宿主验收 GLB 蒙皮和关节变化，未运行自定义表面图。

#47 验证 `RawShaderMaterial` 的显式矩阵、归一化 RGBA 属性、时间和透明输出。两端各有 4 个像素不同，四位小数显示 0.0000。看板统计解码后的 RGB 差异像素，避免依赖舍入值或 PNG 压缩字节。支持范围仍受 [TSL 指令、纹理与 GLSL 子集](../packages/three/README.md)约束。独立节点专项另测 640 × 400、4× MSAA 下五种状态，15 张图，两端对原版最大 MAE 均为 0.0362，两端互比均为 0.0000。

### 4. 光照与后处理

#39 加入高度图屏幕导数、独立 sRGB 粗糙度和金属度视图。使用单位切向量避免凹凸强度随视距改变。木地板区域两端误差均为 0.2199。在同一灯位将 `bumpScale` 置零、曝光加倍，Web 对自身主图的 MAE 分别为 0.6060 和 10.5598。#40 验证聚光灯组、投影和辅助线。#46 的半浮点天空探针缓存大气参数快照，限定纯天空、无旋转的 256 像素面捕获。

[合成器](../packages/engine/RENDERING.md)支持 `AfterimagePass`，历史帧随尺寸变化或手动重置失效。补齐 #43 网点与色差和 #45 Sobel 所需的采样、亮度和输出转换。#44 主图和动作图三路逐像素一致，关掉残影后各自相对主图 MAE 为 0.9862。线性色彩阶段可选 Linear、Reinhard 等色调映射，节点表面在输出变换前混雾。时间残影和这些卷积示例只覆盖有限的颜色链，未验证任意深度后处理。

## 逐例对照

### 第二批首次测量

| # | 上游场景 | Tide 采样 | Web | Metal | Web ↔ Metal |
| ---: | --- | ---: | ---: | ---: | ---: |
| 33 | [索引网格](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_buffergeometry_indexed.html) | 4× | 0.0010 | 0.0010 | 0.0000 |
| 34 | [索引雪花](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_buffergeometry_lines_indexed.html) | 1× | 0.0031 | 0.0031 | 0.0000 |
| 35 | [线条形变](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_buffergeometry_lines.html) | 1× | 0.0041 | 0.0041 | 0.0000 |
| 36 | [顶点色与线框](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_geometry_colors.html) | 4× | 0.2427 | 0.2432 | 0.0026 |
| 37 | [环境映射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_envmaps.html) | 1× | 0.2694 | 0.2147 | 0.1339 |
| 38 | [立方体折射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_cubemap_refraction.html) | 4× | 0.3848 | 0.3482 | 0.0979 |
| 39 | [物理灯泡](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_lights_physical.html) | 1× | 0.0793 | 0.0798 | 0.0218 |
| 40 | [动态聚光灯组](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_lights_spotlights.html) | 4× | 0.0168 | 0.0168 | 0.0000 |
| 41 | [TSL 程序化阴影](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_tsl_shadowmap.html) | 4× | 0.0952 | 0.0952 | 0.0000 |
| 42 | [TSL 骨骼动画](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_tsl_skinning.html) | 4× | 0.0540 | 0.0540 | 0.0000 |
| 43 | [网点与色差](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_postprocessing.html) | 1× | 0.0050 | 0.0050 | 0.0000 |
| 44 | [时间残影](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_postprocessing_afterimage.html) | 1× | 0.0000 | 0.0000 | 0.0000 |
| 45 | [Sobel 边缘](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_postprocessing_sobel.html) | 1× | 0.0175 | 0.0175 | 0.0000 |
| 46 | [天空与镜面球](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_shaders_sky.html) | 1× | 0.0804 | 0.0804 | 0.0000 |
| 47 | [原始着色器](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_buffergeometry_rawshader.html) | 1× | 0.0000 | 0.0000 | 0.0000 |
| 48 | [多层玻璃器皿](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_loader_gltf_transmission.html) | 4× | 0.7194 | 0.7564 | 0.0866 |

### 原有 32 项

| # | 上游场景 | Tide 采样 | Web R41 → R42 | Metal R41 → R42 | R42 Web ↔ Metal |
| ---: | --- | ---: | ---: | ---: | ---: |
| 1 | [纹理立方体](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_geometry_cube.html) | 4× | 0.0024 → 0.0013 | 0.0024 → 0.0013 | 0.0000 |
| 2 | [实例拾取](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_instancing_raycast.html) | 4× | 0.2575 → 0.1221 | 0.2575 → 0.1221 | 0.0000 |
| 3 | [透视拾取](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_interactive_cubes.html) | 4× | 0.9403 → 0.0059 | 0.9403 → 0.0059 | 0.0000 |
| 4 | [正交拾取](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_interactive_cubes_ortho.html) | 4× | 1.4971 → 0.0079 | 1.4971 → 0.0079 | 0.0000 |
| 5 | [模型和环境光](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_loader_gltf.html) | 4× | 1.1456 → 0.9459 | 1.1689 → 0.9696 | 0.0794 |
| 6 | [骨骼动画混合](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_animation_skinning_blending.html) | 4× | 0.1399 → 0.0791 | 0.1399 → 0.0792 | 0.0004 |
| 7 | [聚光灯与阴影](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_lights_spotlight.html) | 4× | 0.1582 → 0.0927 | 0.1591 → 0.0937 | 0.0011 |
| 8 | [WebGL 离屏渲染](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_rtt.html) | 1× | 0.0062 → 0.0062 | 0.0062 → 0.0062 | 0.0000 |
| 9 | [HDR 环境反射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_envmaps_hdr.html) | 1× | 0.0376 → 0.0376 | 0.0376 → 0.0376 | 0.0000 |
| 10 | [双层清漆](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_physical_clearcoat.html) | 4× | 0.1755 → 0.1500 | 0.1759 → 0.1504 | 0.0739 |
| 11 | [多尺度泛光](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_postprocessing_unreal_bloom.html) | 1× | 0.0781 → 0.0781 | 0.0781 → 0.0781 | 0.0000 |
| 12 | [玻璃透射与折射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_physical_transmission.html) | 4× | 1.1732 → 1.1679 | 1.1978 → 1.1925 | 0.0749 |
| 13 | [实例法线](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_instancing_performance.html) | 4× | 1.5490 → 0.0267 | 1.5490 → 0.0267 | 0.0000 |
| 14 | [骨骼逆向运动学](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_animation_skinning_ik.html) | 4× | 0.2914 → 0.1758 | 0.2910 → 0.1750 | 0.0016 |
| 15 | [东京关键帧](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_animation_keyframes.html) | 4× | 1.2408 → 0.6849 | 1.1843 → 0.6214 | 0.0889 |
| 16 | [法线与后处理](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_normalmap.html) | 1× | 0.1347 → 0.1347 | 0.1080 → 0.1080 | 0.0513 |
| 17 | [纹理过滤](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_texture_filters.html) | 4× | 0.0836 → 0.0817 | 0.0285 → 0.0266 | 0.0796 |
| 18 | [双点光阴影](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_shadowmap_pointlight.html) | 4× | 0.4803 → 0.1232 | 0.4803 → 0.1232 | 0.0000 |
| 19 | [精灵与 HUD](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_sprites.html) | 1× | 0.0701 → 0.0701 | 0.0306 → 0.0306 | 0.0422 |
| 20 | [局部裁剪](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_clipping.html) | 4× | 0.0594 → 0.0382 | 0.0594 → 0.0382 | 0.0000 |
| 21 | [动态连线](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_buffergeometry_drawrange.html) | 4× | 2.4742 → 0.0229 | 2.4742 → 0.0229 | 0.0000 |
| 22 | [动态实例](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_instancing_dynamic.html) | 4× | 1.1520 → 0.8069 | 1.1519 → 0.8068 | 0.0001 |
| 23 | [点精灵](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_points_sprites.html) | 1× | 0.4504 → 0.4504 | 0.4504 → 0.4504 | 0.0001 |
| 24 | [地形拾取](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_geometry_terrain_raycast.html) | 4× | 0.1879 → 0.0306 | 0.2096 → 0.0535 | 0.0269 |
| 25 | [TSL 实例](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_tsl_instancing.html) | 4× | 0.8173 → 0.8173 | 0.8173 → 0.8173 | 0.0000 |
| 26 | [立方体反射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_materials_basic.html) | 1× | 0.2554 → 0.2554 | 0.2554 → 0.2554 | 0.0000 |
| 27 | [WebGPU 离屏渲染](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_rtt.html) | 1× | 0.0078 → 0.0078 | 0.0079 → 0.0079 | 0.0002 |
| 28 | [动态灯光](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_lights_dynamic.html) | 4× | 0.8635 → 0.8635 | 0.8635 → 0.8635 | 0.0000 |
| 29 | [GPU 粒子](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_compute_particles.html) | 4× | 0.0619 → 0.0619 | 0.0619 → 0.0619 | 0.0000 |
| 30 | [实例蒙皮与景深](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_skinning_instancing.html) | 4× | 0.5861 → 0.5861 | 0.5861 → 0.5861 | 0.0000 |
| 31 | [TSL 地球](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_tsl_earth.html) | 1× | 0.6236 → 0.6236 | 0.6197 → 0.6197 | 0.0247 |
| 32 | [绘制指令组](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_performance_renderbundle.html) | 4× | 0.3058 → 0.3058 | 0.3058 → 0.3058 | 0.0000 |

## 验证与复现

- [三路采集、看板与校验命令](../tools/three/official/README.md)可生成 `index.html`、`matrix.json` 和原始截图。看板分开筛选首批与第二批，支持两两切换、分割线和差异图。12 例提供 13 个局部区域。自动化检查 48 例、324 张官方图、节点各状态与筛选操作。另用独立图像解码逐项复核 96 组主图的 RGB 差异像素数。仓库只保存生成工具和摘要。
- Rust 四库 171 + 50 + 26 + 75 = 322 项全过。另验收 GPU 资源回收 1 项、光照与折射 12 项、平面流 8 项、MSAA 2 项、材质与 PBR 2 项。格式、四库和本轮涉及的 GPU 测试 Clippy 通过。
- 严格 JS 562 项通过，无跳过，包含生产包边界。SDK 用法 42 例、严格 TypeScript 消费端、渲染器、文档宿主、预制体和叠层 GPU、HDR 输出专项、`cargo tide verify alpha-1` 通过。
- 沿用 [RFC v1](architecture-rfc-v1.zh-CN.md)。JS 提交资源引用、批次与节点参数，Rust 和 GPU 执行光栅、着色与折射。宿主承担采集和资源适配。没有为示例增加游戏层分支或新 TS 方言。

沿用[上轮测试入口](alpha-2-rendering-41.zh-CN.md#验证与复现)，在 macOS GPU 主机上运行以下检查。

```sh
cargo test --locked -p tide3d -p tide3d-world -p tide3d-three -p tide3d-js --lib -- --include-ignored --test-threads=1
cargo test --locked -p tide3d-three --features live-targets --lib gpu_bridge_retires -- --ignored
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
