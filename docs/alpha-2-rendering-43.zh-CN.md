# Alpha-2 第四十三轮 · 高级材质与屏幕空间反射

[研发计划](engine-plan.zh-CN.md) · [上轮](alpha-2-rendering-42.zh-CN.md) · [64 项数据](rendering-43/official.json) · [节点专项](rendering-43/node-surfaces.json) · [三路复跑](../tools/three/official/README.md)

64 个官方场景的主图和指定交互均通过采集校验。**192 次运行，10,816 行上游场景模块改动 0 行**。新加入的 16 项里，镜面反射的主图差距最大。织物、拉丝和清漆的 WebGL 参照项误差较低，改用 WebGPU 原版后仍要单独校验。只有 #44 时间残影的主图逐像素一致。两个 Tide3D 宿主互比的平均 RGB MAE 为 **0.0228**。

| 指标 | Tide3D WebGPU | macOS QuickJS + Metal |
| --- | ---: | ---: |
| 前两批 48 项，R42 → R43 | 0.2257 → 0.2251 | 0.2222 → 0.2216 |
| 误差下降 / 持平 / 上升 | 3 / 44 / 1 | 3 / 45 / 0 |
| 第三批 16 项，首次测量 | 0.7379 | 0.7522 |
| 全部 64 项，等权均值 | 0.3533 | 0.3542 |
| 主图逐像素相同 | 1 / 64 | 1 / 64 |

## 样本与判断口径

- **来源**　[three.js r188](https://github.com/mrdoob/three.js/tree/9f75186752b0f456519e854f49f326e368bfa956) 的 622 个候选中执行 48 个 WebGL 和 16 个 WebGPU 示例。前 48 项 8,748 行，第三批 2,068 行。每项从固定版本提取并核对模块摘要。宿主映射模块、资源、时钟和输入，隐藏或替代 GUI、Inspector 与 Stats。#5 固定头盔资源。预处理可展开 Draco。零修改仅统计场景业务模块，不包含这些适配。
- **逻辑**　192/192 指定交互通过。包括镜头、指针、动画、片元时间和材质参数。核对视图与投影矩阵、尺寸、步数和各例观察量。固定随机数与时钟，第 12 步取主图，第 14 步取动作，动作混合用第 104 步。#59 着色器时间保留小数点后九位。未穷举全部 GUI 与长时行为。
- **渲染**　192 张主图、141 张动作图、90 张关闭效果图、36 张参数图，合计 459 张。42 个 Tide3D 相机使用 4× 采样，22 个使用 1×。每条 Tide3D 路径 API 检查 7 项完整、57 项近似，画面 1 项完整、63 项近似。综合状态全部保留近似。30 项开关测试在三路都有通道变化超过 2 的像素。可测变化只能证明该参数生效。
- **宿主**　Apple M4，macOS 27.2.1，Chrome 159.0.8154.113。Tide3D Web 使用 WebGPU，原生 64/64 真实窗口满足 `surface=true` 和 `offscreenFrames=0`。节点专项另用 Metal 离屏读回。固定步截图不评估帧率、功耗或移动端。
- **指标**　768 × 512，统计解码后每通道 RGB 绝对差的均值，范围 0–255。越低越接近同一示例的原版。各例等权，趋势按四位小数统计。前两批对照 [5c94aae](rendering-42/official.json)，不把新增示例的首次测量算作回退。
- **参考图漂移**　与 R42 归档逐项比对，原版 #14 和 #28 分别有 8 和 1 个像素变化，其余 46 张原图相同。#14 的 Web 误差增加 0.0001，但两端 Tide3D 的该图都与上轮逐像素相同。保留实测增量，看板另列每个宿主自身的像素变化数。#11、#12 和 #48 两端的主图误差均下降。

## 四条 P0 的实际覆盖

### 高级 PBR

[物理着色](../src/driven/physical.wgsl)接入薄膜干涉、织物光泽和各向异性 GGX。支持虹彩强度与厚度、织物颜色与粗糙度、各向异性方向五种扩展贴图。#49–51 关闭对应效果时，Web 改变 6.74%、12.30%、12.26% 的像素。#50 的 Web 主图误差为 0.1110，#62 同模型改用另一套环境与原版渲染器后为 1.1472。两项分别与各自参考图比较。

[材质限制](../packages/three/PBR.md)包括最多两张共享物理因子贴图。可用时读取静态网格顶点切线与手性，变形、顶点色或第二 UV 等槽位冲突时使用导数切线。薄膜和织物光照为近似，不保证任意扩展组合与光谱响应。

### 透明排序与多层折射

[透明队列](../packages/three/TRANSMISSION.md)保留组、对象、裁剪空间深度及 ID 的排序语义。JS 把高精度排序值的舍入余量随批次发送，Rust 用 f64 重构。HDR 捕获随相机采用 1× 或 4× 采样，支持 `renderer.transmissionResolutionScale`。预过滤背景直接选择 GGX 层级，避免再模糊一次。

#48 与 #53 各提交两个折射批次。#52 的 25 个透射批次使用 8 个计划层，最近 7 批独立，其余共享最远层输入。#52 关闭色散时 Web 改变 5.26% 的像素，原版为 5.13%。这是一组独立棱镜，八层叠放另有 [GPU 测试](../tests/three_shadows.rs)。仍按对象中心排序，交叉几何和同一实例批内部没有逐像素深度剥离。

### TSL 与可编程材质

[节点编译](../packages/three/node-program.js)扩展 `Fn`、局部赋值、标量条件、双参数 `atan`、阴影接收位置及光照后输出。#55 和 #56 分别记录两个和一个节点程序网格。#57 的 100 个动态物体中该帧提交 94 个节点程序网格。#58 使用物理节点材质的清漆和法线，#59 是直接 GLSL 片元程序，不能用它证明 TSL 覆盖率。

`If` 以条件选择求值，两个分支都会计算。光照前后每阶段最多 48 条指令，视图共享 128 个 vec4 行。直接输出限于严格模式的画布路径。尚未支持通用控制流、任意图组合或独立的可编程多附件管线。

### 屏幕空间反射与景深

[反射图](../packages/three/screen-space.js)从 `ssr(pass(scene, camera))` 进入。三个场景目标保存法线与材质、反射能量与深度、线性场景颜色。反射使用透视校正步进与可选二分细化，单独写出预乘辐射和覆盖率，最后按粗糙度联合过滤。四张 RGBA16F 在该尺寸下合计 12 MiB，未含深度与临时资源。#61 分开核验三次相机捕获和一次离屏反射绘制，避免把全屏绘制误当作相机。

#61 的 Web 主图误差 1.7442，镜头移动后 1.7333，反射强度归零时 0.8145。地面局部误差 4.7036。原版和 Web 的反射开关分别影响 18.60% 和 18.51% 的像素。屏幕外或遮挡后方信息不可见，环境光补足未命中区域。当前帧追踪和空间边缘滤波近似上游重投影与 SMAA，仍缺时间稳定性验收。

#60 在 1,764 个球体上使用 [41 点散景](../packages/engine/composer.js)，关闭散景时 Web 变化 43.51%，原版 43.84%。深度存在 FP16 颜色的 A 通道，要求相同透视相机和不透明深度写入。前景边缘仍可能串色。

## 逐例对照

### 前两批 · R42 → R43

| # | 上游场景 | 采样 | Web 对原版 | Metal 对原版 | Web 对 Metal |
| ---: | --- | ---: | ---: | ---: | ---: |
| 1 | [纹理立方体](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_geometry_cube.html) | 4× | 0.0013 → 0.0013 | 0.0013 → 0.0013 | 0.0000 |
| 2 | [实例拾取](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_instancing_raycast.html) | 4× | 0.1221 → 0.1221 | 0.1221 → 0.1221 | 0.0000 |
| 3 | [透视拾取](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_interactive_cubes.html) | 4× | 0.0059 → 0.0059 | 0.0059 → 0.0059 | 0.0000 |
| 4 | [正交拾取](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_interactive_cubes_ortho.html) | 4× | 0.0079 → 0.0079 | 0.0079 → 0.0079 | 0.0000 |
| 5 | [模型和环境光](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_loader_gltf.html) | 4× | 0.9459 → 0.9459 | 0.9696 → 0.9696 | 0.0794 |
| 6 | [骨骼动画混合](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_animation_skinning_blending.html) | 4× | 0.0791 → 0.0791 | 0.0792 → 0.0792 | 0.0004 |
| 7 | [聚光灯与阴影](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_lights_spotlight.html) | 4× | 0.0927 → 0.0927 | 0.0937 → 0.0937 | 0.0011 |
| 8 | [WebGL 离屏渲染](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_rtt.html) | 1× | 0.0062 → 0.0062 | 0.0062 → 0.0062 | 0.0000 |
| 9 | [HDR 环境反射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_envmaps_hdr.html) | 1× | 0.0376 → 0.0376 | 0.0376 → 0.0376 | 0.0000 |
| 10 | [双层清漆](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_physical_clearcoat.html) | 4× | 0.1500 → 0.1500 | 0.1504 → 0.1504 | 0.0739 |
| 11 | [多尺度泛光](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_postprocessing_unreal_bloom.html) | 1× | 0.0781 → 0.0670 | 0.0781 → 0.0670 | 0.0000 |
| 12 | [玻璃透射与折射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_physical_transmission.html) | 4× | 1.1679 → 1.1673 | 1.1925 → 1.1919 | 0.0749 |
| 13 | [实例法线](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_instancing_performance.html) | 4× | 0.0267 → 0.0267 | 0.0267 → 0.0267 | 0.0000 |
| 14 | [骨骼逆向运动学](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_animation_skinning_ik.html) | 4× | 0.1758 → 0.1759 | 0.1750 → 0.1750 | 0.0016 |
| 15 | [东京关键帧](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_animation_keyframes.html) | 4× | 0.6849 → 0.6849 | 0.6214 → 0.6214 | 0.0889 |
| 16 | [法线与后处理](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_normalmap.html) | 1× | 0.1347 → 0.1347 | 0.1080 → 0.1080 | 0.0513 |
| 17 | [纹理过滤](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_texture_filters.html) | 4× | 0.0817 → 0.0817 | 0.0266 → 0.0266 | 0.0796 |
| 18 | [双点光阴影](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_shadowmap_pointlight.html) | 4× | 0.1232 → 0.1232 | 0.1232 → 0.1232 | 0.0000 |
| 19 | [精灵与 HUD](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_sprites.html) | 1× | 0.0701 → 0.0701 | 0.0306 → 0.0306 | 0.0422 |
| 20 | [局部裁剪](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_clipping.html) | 4× | 0.0382 → 0.0382 | 0.0382 → 0.0382 | 0.0000 |
| 21 | [动态连线](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_buffergeometry_drawrange.html) | 4× | 0.0229 → 0.0229 | 0.0229 → 0.0229 | 0.0000 |
| 22 | [动态实例](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_instancing_dynamic.html) | 4× | 0.8069 → 0.8069 | 0.8068 → 0.8068 | 0.0001 |
| 23 | [点精灵](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_points_sprites.html) | 1× | 0.4504 → 0.4504 | 0.4504 → 0.4504 | 0.0001 |
| 24 | [地形拾取](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_geometry_terrain_raycast.html) | 4× | 0.0306 → 0.0306 | 0.0535 → 0.0535 | 0.0269 |
| 25 | [TSL 实例](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_tsl_instancing.html) | 4× | 0.8173 → 0.8173 | 0.8173 → 0.8173 | 0.0000 |
| 26 | [立方体反射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_materials_basic.html) | 1× | 0.2554 → 0.2554 | 0.2554 → 0.2554 | 0.0000 |
| 27 | [WebGPU 离屏渲染](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_rtt.html) | 1× | 0.0078 → 0.0078 | 0.0079 → 0.0079 | 0.0002 |
| 28 | [动态灯光](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_lights_dynamic.html) | 4× | 0.8635 → 0.8635 | 0.8635 → 0.8635 | 0.0000 |
| 29 | [GPU 粒子](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_compute_particles.html) | 4× | 0.0619 → 0.0619 | 0.0619 → 0.0619 | 0.0000 |
| 30 | [实例蒙皮与景深](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_skinning_instancing.html) | 4× | 0.5861 → 0.5861 | 0.5861 → 0.5861 | 0.0000 |
| 31 | [TSL 地球](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_tsl_earth.html) | 1× | 0.6236 → 0.6236 | 0.6197 → 0.6197 | 0.0247 |
| 32 | [绘制指令组](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_performance_renderbundle.html) | 4× | 0.3058 → 0.3058 | 0.3058 → 0.3058 | 0.0000 |
| 33 | [索引网格](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_buffergeometry_indexed.html) | 4× | 0.0010 → 0.0010 | 0.0010 → 0.0010 | 0.0000 |
| 34 | [索引雪花](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_buffergeometry_lines_indexed.html) | 1× | 0.0031 → 0.0031 | 0.0031 → 0.0031 | 0.0000 |
| 35 | [线条形变](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_buffergeometry_lines.html) | 1× | 0.0041 → 0.0041 | 0.0041 → 0.0041 | 0.0000 |
| 36 | [顶点色与线框](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_geometry_colors.html) | 4× | 0.2427 → 0.2427 | 0.2432 → 0.2432 | 0.0026 |
| 37 | [环境映射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_envmaps.html) | 1× | 0.2694 → 0.2694 | 0.2147 → 0.2147 | 0.1339 |
| 38 | [立方体折射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_materials_cubemap_refraction.html) | 4× | 0.3848 → 0.3848 | 0.3482 → 0.3482 | 0.0979 |
| 39 | [物理灯泡](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_lights_physical.html) | 1× | 0.0793 → 0.0793 | 0.0798 → 0.0798 | 0.0218 |
| 40 | [动态聚光灯组](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_lights_spotlights.html) | 4× | 0.0168 → 0.0168 | 0.0168 → 0.0168 | 0.0000 |
| 41 | [TSL 程序化阴影](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_tsl_shadowmap.html) | 4× | 0.0952 → 0.0952 | 0.0952 → 0.0952 | 0.0000 |
| 42 | [TSL 骨骼动画](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_tsl_skinning.html) | 4× | 0.0540 → 0.0540 | 0.0540 → 0.0540 | 0.0000 |
| 43 | [网点与色差](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_postprocessing.html) | 1× | 0.0050 → 0.0050 | 0.0050 → 0.0050 | 0.0000 |
| 44 | [时间残影](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_postprocessing_afterimage.html) | 1× | 0.0000 → 0.0000 | 0.0000 → 0.0000 | 0.0000 |
| 45 | [Sobel 边缘](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_postprocessing_sobel.html) | 1× | 0.0175 → 0.0175 | 0.0175 → 0.0175 | 0.0000 |
| 46 | [天空与镜面球](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_shaders_sky.html) | 1× | 0.0804 → 0.0804 | 0.0804 → 0.0804 | 0.0000 |
| 47 | [原始着色器](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_buffergeometry_rawshader.html) | 1× | 0.0000 → 0.0000 | 0.0000 → 0.0000 | 0.0000 |
| 48 | [多层玻璃器皿](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_loader_gltf_transmission.html) | 4× | 0.7194 → 0.7013 | 0.7564 → 0.7384 | 0.0867 |

### 第三批 · 首次测量

| # | 上游场景 | 采样 | Web 对原版 | Metal 对原版 | Web 对 Metal |
| ---: | --- | ---: | ---: | ---: | ---: |
| 49 | [虹彩灯](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_loader_gltf_iridescence.html) | 4× | 0.6931 | 0.6931 | 0.0000 |
| 50 | [织物椅](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_loader_gltf_sheen.html) | 4× | 0.1110 | 0.1110 | 0.0000 |
| 51 | [各向异性灯](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_loader_gltf_anisotropy.html) | 4× | 0.1704 | 0.2247 | 0.0728 |
| 52 | [棱镜色散](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_loader_gltf_dispersion.html) | 4× | 1.1714 | 1.1714 | 0.0000 |
| 53 | [WebGPU 玻璃器皿](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_loader_gltf_transmission.html) | 4× | 0.7559 | 0.7853 | 0.0868 |
| 54 | [WebGPU 透射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_materials_transmission.html) | 4× | 1.2303 | 1.2546 | 0.0748 |
| 55 | [程序化阴影偏移](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_shadowmap.html) | 4× | 1.1535 | 1.1535 | 0.0000 |
| 56 | [TSL 角度切片](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_tsl_angular_slicing.html) | 4× | 1.2451 | 1.2946 | 0.0796 |
| 57 | [TSL 直接输出](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_postprocessing_direct.html) | 1× | 0.2407 | 0.2407 | 0.0000 |
| 58 | [TSL 清漆](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_tsl_clearcoat.html) | 4× | 0.1469 | 0.1470 | 0.0739 |
| 59 | [程序化片元](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_shader.html) | 1× | 0.0004 | 0.0004 | 0.0000 |
| 60 | [散景景深](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_postprocessing_dof.html) | 1× | 0.9260 | 0.9276 | 0.0196 |
| 61 | [屏幕空间反射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_postprocessing_ssr_mirror.html) | 1× | 1.7442 | 1.7459 | 0.0279 |
| 62 | [WebGPU 织物椅](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_loader_gltf_sheen.html) | 4× | 1.1472 | 1.1712 | 0.0610 |
| 63 | [WebGPU 虹彩灯](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_loader_gltf_iridescence.html) | 4× | 0.7992 | 0.7992 | 0.0000 |
| 64 | [WebGPU 各向异性灯](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_loader_gltf_anisotropy.html) | 4× | 0.2715 | 0.3146 | 0.0728 |

## 自动验证与复跑

- Rust 四库 173 + 50 + 26 + 75 = 324 项通过，另有资源回收 1 项、光照与折射 18 项、平面流 8 项、MSAA 2 项、材质和 PBR 各 1 项。格式与 Clippy 通过。
- 严格 JS 572 项通过，0 跳过，包含生产包边界。SDK 用法 42 例，严格 TS 消费端、渲染器、文档宿主、预制体和叠层 GPU、着色器、HDR、节点专项与 `cargo tide verify alpha-1` 通过。
- 看板自动切换 64 个示例、459 张截图，复核 4 个专项筛选、区域放大、滑动对比和差异热图。原始素材、上游模块、离线页面与 PNG 保留在本地。仓库提交可重建的[执行器](../tools/three/official/README.md)与摘要。
- 优先追踪 #61 的反射覆盖与时间稳定性、#56 背面裁切和投影、#52–54 玻璃边界。使用当前固定帧配合镜头移动和参数响应复测，保留相同镜头与曝光。

```sh
node tools/three/build.mjs
cargo build --release --locked -p tide3d-js --bins
node tools/three/official/web.mjs
TIDE_VIEW_FLOAT_REPLAY=1 node tools/three/official/native.mjs
node tools/three/reference/node-surfaces.mjs
OFFICIAL_NODES=target/node-surfaces node tools/three/official/report.mjs
node tools/three/official/verify.mjs
node tools/three/sdk-usage.mjs
cargo tide verify alpha-1
```

若持有 R42 的原始归档，运行最后的报告与看板验收前设置 `OFFICIAL_PREVIOUS` 指向包含 `three/`、`web/` 和 `macos/` 的目录。缺少历史图片时仍可按仓库中的基线数据计算对原版的误差变化。
