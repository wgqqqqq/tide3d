# 官方示例三路对照

[研发计划](../../../docs/engine-plan.zh-CN.md)的 A1 和 A2 使用同一份上游场景。B1 和 B2 的[群岛商路回放](../reference/trade/README.md)和[双厂调度回放](../reference/dispatch/README.md)单独验收。两条路线可以独立执行。

## 复跑

按[宿主说明](../native/README.md#开始)准备依赖。使用本地 three.js r188 仓库，默认路径为 `../three.js`，可用 `THREE_DIR` 指定。读取 [9f7518675](https://github.com/mrdoob/three.js/tree/9f75186752b0f456519e854f49f326e368bfa956) 的 git 对象，不覆盖工作树。需要 Playwright、支持 WebGPU 的 Chromium 和可用的 Metal 设备。默认使用无头 Chromium 与无窗口 QuickJS 录制。首次运行头盔示例需要 curl 下载 [DamagedHelmet](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/DamagedHelmet)，校验 SHA-256 后缓存到输出目录的 assets 下。

```sh
node tools/three/build.mjs
cargo build --release --locked -p tide3d-js --bin tide-js
node tools/three/official/web.mjs
node tools/three/official/native.mjs
node tools/three/reference/node-surfaces.mjs
node tools/three/reference/reflection-history.mjs
node tools/three/reference/transparent-faces.mjs
node tools/three/reference/physical-maps.mjs
export OFFICIAL_NODES=target/node-surfaces OFFICIAL_MOTION=target/reflection-history
export OFFICIAL_TRANSPARENT=target/transparent-faces OFFICIAL_PHYSICAL=target/physical-maps
node tools/three/official/report.mjs
node tools/three/official/verify.mjs
```

- Web 和原生脚本接受可选的完整示例名，如 `webgl_lights_spotlight webgl_rtt`。单跑浏览器一侧时指定 `OFFICIAL_HOST=three` 或 `OFFICIAL_HOST=web`。
- `OFFICIAL_OUT` 可指定独立目录。只重跑一个示例会保留其他示例的旧记录。完整验收应在同一引擎版本下运行整组。脚本逐个保存失败信息，查看 `matrix.json` 里的 `rows[].results` 确认是否通过，不能只看进程状态。
- `index.html` 内嵌图片，可离线查看。`matrix.json` 保留对照数据和能力索引。`three/`、`web/`、`macos/` 下是截图和原始记录。622 个条目按文件名前缀分组，64 个优先项均进入执行器。搜索结果包含静态依赖线索。

## 对照范围

同一模块摘要、固定随机序列和时钟。Web 替换 three 模块映射，后处理导入指向 Tide3D 合成器，WebGPU 示例使用 SDK 的 WebGPU 和 TSL 子集，额外注入测试观察器、资源路由和隐藏浮层的样式。原生提取原模块并打包，用 QuickJS、Metal 与资源解码适配层运行。Stats 和 GUI 使用宿主替代，动作测试调用已注册的回调。头盔的远程索引缩为一个固定模型。保留外部资源归属，运行脚本不把上游源码或资源提交到本仓库。

截图采用 768 × 512，第 12 个固定步。按需绘制的玻璃示例在没有回调时由宿主重绘。首先比较视图矩阵、投影矩阵、尺寸与时钟，再算 RGB 每通道平均绝对误差（0–255）。交互检查用第 14 帧，动作混合用第 104 帧。基准输出作为参照，实测画面有像素差异时保守标为近似。完整只代表对应检查项，未执行项单列。未测稳态 FPS、功耗或真机性能。

## Alpha-2 第四十五轮

[验收记录](../../../docs/alpha-2-rendering-45.zh-CN.md) · [逐项数据](../../../docs/rendering-45/official.json) · [基线](../../../docs/rendering-44b/official.json)

- 原生使用 `OFFICIAL_WINDOW=0` 或默认值。无头 Chromium、QuickJS 和 Metal 离屏运行全部 64 项。执行上方四个独立实验后再生成报告，共 38 种状态。录制和验收期间保持同一组环境变量。
- 对照 `5369cd5`。如果保留了 R44 第二阶段归档，在运行 `report.mjs` 前指定 `export OFFICIAL_PREVIOUS=/path/to/r44b/official`。该目录应有 `three/`、`web/`、`macos/` 及各自的原始记录和主图。工具核对相机、源码摘要与主图哈希后，允许在“滑动对比与像素差异图”内选择同一宿主的两轮主图。无归档时只对照仓库记录的历史指标。
- 30 个带开关的示例另算效果区 MAE。以本轮原版主图与关闭效果的截图为准，取任一 RGB 通道变化超过 2 的像素。只用这个固定区域分别比较新旧两轮 Tide3D 主图与本轮原版。这样可以分开判断全图误差和受效果影响区域的误差。

## Alpha-2 第四十四轮第二阶段

[验收记录](../../../docs/alpha-2-rendering-44b.zh-CN.md) · [逐项数据](../../../docs/rendering-44b/official.json) · [前一阶段](../../../docs/rendering-44/official.json)

- 默认不打开任何窗口。`native.mjs` 调用 [tide-js --record](../native/README.md#无窗口-gpu-验证) 完成原场景的主图、动作和效果切换。`verify.mjs` 核验 `captureMode=headless`、`surface=false` 及离屏帧数。GPU、设备或脚本出错会直接失败。仅在明确测试呈现窗口时构建 `tide-view` 并为录制和验收同时设置 `OFFICIAL_WINDOW=1`，此模式会创建可见窗口。两种模式应分别指定 `OFFICIAL_OUT`。
- 对照基线 `7cc8d03`。持有该版本原始截图时，在报告与验收前设置 `export OFFICIAL_PREVIOUS=/path/to/r44-first/official`。按同宿主主图变化与原版主图变化独立筛选。动作、关闭效果和主图各自使用对应的历史误差。报告核对镜头、版本与 SHA-256。
- 四组专项合计 27 种状态。节点、贴图和透明各自对原版 WebGPU。独立运动用相同最终帧和关历史对照排查失效样本。全部独立于官方优先池计数。`verify.mjs` 成功后把可提交的摘要写入 `summaries/`，原始素材与大图不进 Git。

## Alpha-2 第四十四轮第一阶段

[验收记录](../../../docs/alpha-2-rendering-44.zh-CN.md) · [64 项数据](../../../docs/rendering-44/official.json) · [反射专项](../../../docs/rendering-44/reflection-history.json)

- 64 个场景均与 [R43](../../../docs/rendering-43/official.json) 对照。该阶段若保留了上一轮原始归档，先设置 `export OFFICIAL_PREVIOUS=/path/to/r43/official`，该目录应有 `three/`、`web/`、`macos/`。报告核对主图 SHA-256、镜头和时钟，并统计每个宿主相对上轮变化的像素。缺少图片时只对照各轮记录的 RGB MAE。
- #61 的主图与移动镜头检查 `camera-reprojection`。该状态只说明历史纹理可读。另运行 `node tools/three/reference/reflection-history.mjs`，固定最后一帧，仅改变前一帧的相机、遮挡或发光颜色。查看 `target/reflection-history/report.json` 和 12 张独立截图。此专项使用 WebGPU 和原生 Metal 离屏，单独统计。

## Alpha-2 第四十三轮

[验收记录](../../../docs/alpha-2-rendering-43.zh-CN.md)和[逐项数据](../../../docs/rendering-43/official.json)以 [R42](../../../docs/rendering-42/official.json) 的 48 项为历史基线。[第三批](assets.mjs) 16 个模块单列首次测量。看板可按高级 PBR、透明与折射、可编程材质、屏幕空间与后处理筛选，同一例可验证多项能力。切换主图、交互和效果开关时，三张截图及对应误差同步变化。`info.render.calls` 的计数范围可能仅含末次绘制，不能据此比较整帧成本。

- #49–54、#62–64 对照 glTF 薄膜、织物、拉丝、色散和透射。核对扩展、物体数、环境和镜头。#52 的 25 个透射批次同时检查八层预算。#50 与 #62 的上游布光和背景不同，需分别与各自的原版比较。
- #55–59 对照接收阴影、角度裁切、直接输出、清漆和片元时间。#59 第 14 步记录时间到小数点后九位，避免不同 JS 运行时浮点尾数影响动作判定。#60 记录散景前后的 1,764 个球体和指针移动。
- #61 检查相机移动、反射强度归零及当前帧路径。原版使用 Inspector 的公开示例参数，隐藏面板并在冻结场景时间下刷新效果。Tide3D 使用分次捕获和空间滤波，未执行历史重投影或完整 SMAA。
- `results[].primaryPngHash` 是本次主图文件的 SHA-256，便于追踪基准漂移。画质判断仍使用解码后 RGB。在 R43 版本中，若持有 R42 的原始截图和 JSON，可在运行 report 和 verify 之前设置 `export OFFICIAL_PREVIOUS=/path/to/r42/official`。看板会校验场景、镜头与时间，同时列出每一宿主的像素变化数。`verify.mjs` 逐项切换图组，检查三张图尺寸、筛选计数、放大、分割和差异图。

## Alpha-2 第四十二轮

[验收记录](../../../docs/alpha-2-rendering-42.zh-CN.md)按两个集合报告。#1–32 保留 [R41 基线](../../../docs/rendering-41/official.json)，#33–48 首次采集，纳入第二批筛选，不计入改善与回退。第二批清单和动作类别在 [assets.mjs](assets.mjs) 的 `secondBatch` 中。新例各自检查主图、相机、动作后状态和动作图。

- 几何、折射和节点材质覆盖索引、变形线条、立方图反射与折射、节点阴影、骨骼动画和原始着色器。#48 从 r188 获取 UltraHDR 环境和 GLB，在时钟起点执行与浏览器一致的模型就绪检查，避免自动旋转多走一步。
- 灯光与后处理覆盖物理灯泡、动态聚光灯、镜面天空、网点与色差、时间残影和 Sobel。#39 在相同灯位关闭凹凸贴图或把曝光加倍。看板区分改变参数产生的响应与对原版的误差，独立核对动作图和参数图。

## Alpha-2 第四十一轮

[本轮验收](../../../docs/alpha-2-rendering-41.zh-CN.md)按 [R40 主图](../../../docs/rendering-40/official.json)统计变化。默认打开 #15。在「滑动对比与像素差异图」中切换路径，选「放大」查看天空、建筑等固定区域。主图的 `regions` 以 `focus` 中的左上角和右下角像素坐标计算，右、下界不计入。区域只用于定位误差，不参与全图排名。

- #15 在同一相机、同一动画时刻分别关闭云、调整气溶胶、移动云层与关闭环境遮蔽，保留最初的环境探针。#12 调整粗糙度、厚度与色散。对照色散时两帧厚度都为 5，折射率都为 1.5。其余变体的响应均与主图比较。#11 保留三组泛光变体。脚本在每次绘制后还原参数，三路均校验参数、时刻和像素响应。
- 独立 TSL 专项加入片元表达式和带纹理的程序化阴影遮罩。与原版比较五种状态，记录实际着色路径。该场景有改动，不能与上一轮专项的误差直接比较。

## Alpha-2 第四十轮

[32 项三路结果](../../../docs/alpha-2-rendering-40.zh-CN.md)对照 [R39 冻结记录](../../../docs/visual/official.json)。主图对齐后，按同一版本、分辨率和源码摘要计算每条路径的误差变化。点击「误差减小」或「误差增大」筛选任一 Tide 路径满足条件的示例。展开「滑动对比与像素差异图」可以选任意两路，拖动分界线或将逐通道绝对差放大四倍。主图、交互后和关闭效果各自比较。

- 默认打开 #11。脚本在同一帧另外设置阈值 0.25、五层颜色与半径、Neutral 和 0.8 曝光，逐次还原。`variants` 记录参数，`responses` 记录相对同路径主图的变化，`variantDiff` 记录同参数跨路径误差。相机绘制的实际采样数与覆盖计数可查 `evidence`。
- 独立 TSL 专项使用 `node-surfaces.js`。设置 `OFFICIAL_NODES` 才会将 5 × 3 张截图嵌入看板，生成时核对脚本摘要和上游修订。原生使用 `tide-js` 离屏输出。该组单独列示，不影响 32 项官方示例的计数。
- `verify.mjs` 用于完整批次，检查三路出图、原生窗口、指定交互、响应、对照和截图解码，并实际操作看板。只跑一部分时可跳过这一步，直接阅读报告。

## Alpha-2 第三十九轮

执行全部 25 份 WebGL 与 7 份 WebGPU 示例。浏览器分别使用上游渲染器和 Tide3D WebGPU。原生路径在 QuickJS 中执行相同场景，Metal 真窗口录制。`#webgpu_tsl_earth` 等哈希可定位示例。看板提供 R39 新增、按主图误差降序、依赖搜索、主图、效果关闭、交互后及逐项证据。默认打开地球。

- `webgl_animation_skinning_ik` 和 `webgl_animation_keyframes` 的 Draco 数据在原生打包阶段由同一上游修订的解码器展开。扩展纹理在原生端解码。未实现运行时 Draco Worker。
- `webgpu_lights_dynamic` 从 2 盏点光开始，重放 14 次原例的加灯命令。命令有独立的固定随机流，比较全部灯的颜色、强度和位置。`webgpu_compute_particles` 核对 20 万粒子和两次指针命中，比较两帧更新期间的四次计算调用。浏览器探针安装晚于初始化，比较增量。
- `webgl_clipping` 和 `webgpu_skinning_instancing` 增加关闭裁剪、绕过深度模糊的同帧对照。`webgpu_performance_renderbundle` 通过普通网格提交，未验证 GPU 命令复用。详情见[第 39 轮实测](../../../docs/alpha-2-visual.zh-CN.md)。

## Alpha-2 第三十八轮

执行器使用 17 份 WebGL 与 2 份 WebGPU 原版输入。保留全部 32 项的原优先级次序。看板按场景提供原版、Web 和 Metal 的主图与两两差异。特效开关、精灵区域和交互数据独立验收。`webgpu_rtt`、`webgpu_lights_dynamic` 的控制项可回放，Inspector 调试面板不在对照内。主帧、开关和动作配对结果及近似项见[本轮验收](../../../docs/alpha-2-rendering.zh-CN.md)。如录制期间窗口会被遮挡，可为原生命令单独设置 `TIDE_VIEW_FLOAT_REPLAY=1`。只在显式开启真实窗口录制时浮动该测试窗口。

## Alpha-2 第二十一轮

12 个示例分别运行于原版 WebGL 2、Tide3D WebGPU 和 QuickJS + Metal，36 组主画面和规定交互均通过。上游模块共 2,339 行，其中新增 796 行，业务改动 0 行。对照前检查每份原始模块的 SHA-256。三路共用的测试时钟、导入映射、资源和宿主适配另计。旧的八个场景复跑结果与下表历史数据一致。

| 新增示例（省略 webgl_） | 核对内容 | Web MAE | Metal MAE | 开关改变的像素比例，原版 / Web / Metal |
| --- | --- | ---: | ---: | --- |
| materials_envmaps_hdr | 六个 HDR 面、金属环和天空 | 1.7245 | 1.7245 | 29.12% / 29.27% / 29.27% |
| materials_physical_clearcoat | 四个材质球、四张底层法线、两张清漆法线 | 2.5086 | 2.5090 | 16.88% / 16.84% / 16.82% |
| postprocessing_unreal_bloom | 有动画的 glTF、亮部提取与多尺度光晕 | 1.2354 | 1.2354 | 100% / 100% / 100% |
| materials_physical_transmission | 透射、玻璃遮罩和远景折射 | 6.3222 | 6.3299 | 7.08% / 6.23% / 6.23% |

点看板的“关闭效果”，可查看原图之外的 12 张对照图。测试在同一帧将 `envMapIntensity`、`clearcoat`、泛光 `strength` 或 `transmission` 之一置零，重新绘制后立即恢复。记录至少一条 RGB 通道变化超过 2 的像素比例。无响应标为阻塞，有响应仅证明该参数确实改变了画面。开关对照和原版对比的含义不同。

四个新增项均标为近似。HDR 立方体转全景图后由 Rust 预滤波，静态房间探针只近似采集漫反射和自发光。清漆法线使用各向同性过滤。玻璃只折射环境贴图，无法展示近处几何和背面的二次折射。详见 [PBR 限制](../../../packages/three/PBR.md)。[后处理适配器](../../../packages/engine/RENDERING.md)只支持世界、泛光、输出的组合。复查 r188 的合成增益后，泛光的单帧 MAE 从 28.5597 降至 1.2354。离屏绘制次数不能从末次屏幕绘制统计推断。

## Alpha-2 第二十轮

原版 WebGL 2、Tide3D WebGPU、QuickJS + Metal 各 8 例出图并通过规定交互。上游模块合计 1,543 行，业务改动 0 行，宿主和测试适配另计。下表为单台 Apple Silicon Mac 的观测值，跨平台误差用于定位问题。

| 上游示例（省略 webgl_） | 检查 | Web MAE | Metal MAE |
| --- | --- | ---: | ---: |
| geometry_cube | 木纹、旋转与缩放窗口 | 0.1223 | 0.1223 |
| instancing_raycast | 1,000 个实例，射线命中和颜色变化 | 0.2575 | 0.2575 |
| interactive_cubes | 透视高亮，521 个可见、1,479 个剔除 | 0.9410 | 0.9410 |
| interactive_cubes_ortho | 正交高亮，2,000 个可见 | 1.4971 | 1.4971 |
| loader_gltf | 头盔、贴图、HDR 天空和轨道相机 | 6.3732 | 6.3763 |
| animation_skinning_blending | 关节矩阵、行走到待机的混合权重 | 0.4736 | 0.4736 |
| lights_spotlight | PLY、运动光源、纹理投影与阴影 | 0.1788 | 0.1796 |
| rtt | 一次离屏，两次屏幕绘制，指针移动 | 0.2344 | 0.2344 |

差异最大的是头盔。背景降采样至最多 1024 × 512，环境反射预过滤和高光仍有差异。当前只支持单个聚光投影或单个方向光阴影相机。RTT 的辅助方向光占用局部光槽，使用远处恒定光近似。屏幕叠加只验证了显式清屏后连续回采的组合。更完整的色彩与阴影覆盖参见 [PBR](../../../packages/three/PBR.md)。

专项回归覆盖离屏纹理保持线性、屏幕只做一次颜色转换，及 Blinn–Phong 保留颜色。首轮离屏错误在同一构图下产生约 18.10 的均差，修复后降至 0.2344。测试保留首个发现问题的上游调用方式。
