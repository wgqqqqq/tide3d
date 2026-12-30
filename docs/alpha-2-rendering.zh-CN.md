# Alpha-2 第 38 轮 · 渲染完整性与 three.js 视觉对齐

基线 [fd5148d](https://github.com/wgqqqqq/tide3d/commit/fd5148dbc383d707337d9cf14adc4b911e1fda6d) · [计划](engine-plan.zh-CN.md) · [官方结果](rendering/official.json) · [游戏结果](rendering/prism.json) · [上轮记录](alpha-2-bridge.zh-CN.md)

本轮限定在渲染与验证。保留第 37 轮两位作者的两版游戏、模拟步、交互路线与美术，使用本机 Apple M4、Chrome 159 和 macOS QuickJS + Metal。Web 端 Tide3D 走 Rust / Wasm / WebGPU。原版路径按上游原生后端运行。未测帧率、移动端和跨 GPU 厂商差异。

## 《折光工坊》

[原版作者](../tools/three/reference/prism/v2/three/main.ts)的场景通过模块映射复用。35 个同输入检查点覆盖碰撞、滑墙、重复操作、跨进程读档、初稿升级、校准、获胜、重开和超时。每组按版本检查可玩包摘要和游戏状态，所有配对均为 0 处状态差异。两位作者各一条 Metal 路径，14 次原生进程均使用窗口呈现，录制期间非窗口帧数为零。

| 同一作者的配对 | RGB MAE 均值 | 观察 |
| --- | ---: | --- |
| 原版 three.js WebGPU → Tide3D Web | 0.1587 | 同一份浏览器 Canvas 与 HUD 代码 |
| 原版 three.js WebGPU → Tide3D Metal | 1.7604 | R37 为 4.2217。变更版胜利截图从 9.0011 降至 1.9369 |
| 原版作者 Tide3D Web → Metal | 1.6301 | JS 运行时、Canvas 字体和图片处理路径也发生变化 |
| [Tide3D 作者](../tools/three/reference/prism/v2/tide/main.ts)的 Web → Metal | 0.000002 | 两端使用相同可玩包。最大通道差 1，35 组均有非零像素差 |

画面固定 1280 × 800，MAE 按解码 RGB 的 0–255 通道值计算。原版对 Metal 的最大整图差异在变更版双站点亮，MAE 2.0632，3.18% 像素存在通道差超过 16。按全宽从上到下分三段，顶部 70 行平均 5.0338，中央 655 行 1.2974，底部 75 行 2.7491。两版胜利弹层共用矩形 `[350,330,930,530)` 为 5.2693。字形与半透明合成仍有差异，无法从整图指标分离每种原因。

四份业务 TS 均未修改。变更版原版作者 754 行、独立 Tide3D 作者 619 行，按 Prettier 3.5.3 宽 100 统计非空行。两个版本的美术不同，不跨作者比较像素。原版作者在 Metal 使用 Tide3D 的模块、Canvas2D、存储和启动帧适配。删去背景板和精灵替身后，按同一口径计的原生适配 JS 从 127 行降至 78 行。原版渲染器只在浏览器运行。

## 官方 r188

[固定上游版本](https://github.com/mrdoob/three.js/tree/9f75186752b0f456519e854f49f326e368bfa956/examples)共 622 个候选，32 个优先项。19 个执行项包含 17 个 WebGL 2、2 个 WebGPU。比较的是 3,619 行原始场景模块，三路逐项校验 SHA-256，修改 0 行。测试另行处理导入映射、资源路由、时钟、GUI、固定模型和输入，详见[运行边界](../tools/three/official/README.md)。没有把 Inspector、浏览器 DOM 或整套插件列为已兼容。

三路共 57 张主图、57 组指定交互。19 个原生窗口均为 Metal 且没有非窗口帧。Tide3D 的 38 组均为近似。另 13 个优先项未执行。每张图 768 × 512，在第 12 步取主图。对齐视图、投影矩阵和时钟后再比较。交互验证第 14 步，骨骼混合取第 104 步。表中后两端各自对原版，末列为两端互比。按场景等权平均，0.0000 表示四舍五入到四位小数。

| 优先级 | 官方示例 | Web | Metal | Web ↔ Metal |
| ---: | --- | ---: | ---: | ---: |
| 1 | `webgl_geometry_cube` | 0.0024 | 0.0024 | 0.0000 |
| 2 | `webgl_instancing_raycast` | 0.2575 | 0.2575 | 0.0000 |
| 3 | `webgl_interactive_cubes` | 0.9410 | 0.9410 | 0.0000 |
| 4 | `webgl_interactive_cubes_ortho` | 1.4971 | 1.4971 | 0.0000 |
| 5 | `webgl_loader_gltf` | 1.9794 | 1.9967 | 0.0791 |
| 6 | `webgl_animation_skinning_blending` | 0.1399 | 0.1399 | 0.0004 |
| 7 | `webgl_lights_spotlight` | 0.1582 | 0.1591 | 0.0011 |
| 8 | `webgl_rtt` | 0.2344 | 0.2344 | 0.0000 |
| 9 | `webgl_materials_envmaps_hdr` | 1.6923 | 1.6923 | 0.0000 |
| 10 | `webgl_materials_physical_clearcoat` | 2.1675 | 2.1677 | 0.0734 |
| 11 | `webgl_postprocessing_unreal_bloom` | 0.9794 | 0.9794 | 0.0000 |
| 12 | `webgl_materials_physical_transmission` | 1.4758 | 1.4997 | 0.0747 |
| 16 | `webgl_materials_normalmap` | 0.1443 | 0.1193 | 0.0511 |
| 17 | `webgl_materials_texture_filters` | 0.0836 | 0.0285 | 0.0796 |
| 18 | `webgl_shadowmap_pointlight` | 0.4803 | 0.4803 | 0.0000 |
| 19 | `webgl_sprites` | 0.0704 | 0.0312 | 0.0423 |
| 23 | `webgl_points_sprites` | 1.4482 | 1.4482 | 0.0001 |
| 27 | `webgpu_rtt` | 0.4331 | 0.4331 | 0.0002 |
| 28 | `webgpu_lights_dynamic` | 0.8646 | 0.8646 | 0.0000 |
| | 19 项平均 | 0.7921 | 0.7880 | 0.0212 |

只比较上轮相同的 12 个示例，Web 平均从 1.8224 降到 0.9604，Metal 从 1.8234 降到 0.9639。清漆仍有最明显的整图误差。新增加的纹理过滤、精灵等低误差示例未用于计算轮次改善。

### 四条 P0 的证据和边界

1. **透明合成与精灵**。SDK 直接支持 UV 背景、锚点、旋转、相机朝向、屏幕尺寸与透明顺序。手动清屏的多相机画面按 WebGL 显示编码或 WebGPU 线性颜色合成。#19 除统计 205 个精灵，还分四个场景象限和五个 HUD 区域读像素，能拦下只剩 HUD 的错误。#23 五层点精灵使用四边形与 4× MSAA，关闭贴图后的变化覆盖原版 56.68%、两端 66.87%，仍有覆盖率差异。
2. **多 Pass**。[EffectComposer](../packages/engine/RENDERING.md) 复用颜色目标，支持插入、移除、禁用、调整尺寸和恢复原目标。#16 在 Metal 主帧有 5 次绘制，依次为模型、漂白、校色、输出、FXAA。#11 用五层 HDR Bloom。#27 的离屏纹理、色相与饱和度使用局部 TSL 支持。单场景颜色链不开放深度纹理、任意外部 Pass 或模板遮罩。FXAA 采用短采样近似。
3. **多光阴影**。主方向光之外，点光、聚光及其他方向光合计最多 8 盏，独立阴影视图共 12 层，每个点光用 6 层，聚光投影纹理限 1 张。#18 关闭两盏灯的阴影后，变化覆盖原版 43.25%、两端 43.24%。[GPU 读回](../tests/three_shadows.rs)覆盖双灯交界、熄灯、换序、移动、重建与退场。PCF 仍为近似。#28 只测两盏灯运动和镜头响应。
4. **PBR、间接光与纹理**。保留 2K 天空分辨率，完善逐图采样器、颜色与数据 Mip 生成、法线和清漆法线、Phong 高光图及透明贴图。折射读取当帧不透明场景，同源 HDR 天空保留线性亮度。#12 中央 274 × 274 区域对原版为 2.5307 / 2.5450，屏外回退环境，不递归采样其他玻璃或透明层。粗糙折射、探针预过滤和清漆仍属近似。[材质能力表](../packages/three/PBR.md)列出 UV、压缩图与手工 Mip 等限制。

效果开关测试覆盖 #9–12、#16、#18、#23。变化比例按任意 RGB 通道变化超过 2 的像素计，只能证明参数产生了可见影响。#27、#28 另留三路交互后画面。

## 验证与复现

315 项 Rust 库测试含忽略项、497 项严格 JS 测试、42 个示例的 SDK 用法检查、最小 Game 与单系统生产包边界、严格 TS 消费端导入、渲染器和原生 Canvas 检查通过。灯光与透射 GPU 测试、目标回收测试、Clippy、格式和 `cargo tide verify alpha-1` 通过。录制时发生过窗口遮挡和浏览器管道中断，最终完整重跑。统计只采用固定构建的成功回放。

按[上轮测试命令](alpha-2-bridge.zh-CN.md)准备工具链。严格 JS 命令追加 `tools/three/reference/pbr-maps.test.mjs`。使用同一版本 SDK 和可见桌面，顺序运行下列命令。`TIDE_VIEW_FLOAT_REPLAY=1` 只在打开真实窗口录制时将采集窗口置顶，可按需省略。

```sh
node tools/three/build.mjs
cargo build --locked --release -p tide3d-js --bins
cargo test --locked -p tide3d --test three_shadows -- --ignored --test-threads=1
cargo test --locked -p tide3d-three --features live-targets --lib gpu_bridge_retires -- --ignored
node tools/three/official/web.mjs
TIDE_VIEW_FLOAT_REPLAY=1 node tools/three/official/native.mjs
node tools/three/official/report.mjs
p=tools/three/reference/prism
TIDE_VIEW_FLOAT_REPLAY=1 node "$p/run.mjs" all
node "$p/compare.mjs"
node "$p/cost.mjs"
```

打开 `target/official/index.html` 与 `target/prism/index.html`。后者与截图目录一起使用。手动试玩 `node tools/three/reference/prism/play.mjs port-web v2`。也可将模式换成 `three`、`port`、`tide-web` 或 `tide-mac`。
