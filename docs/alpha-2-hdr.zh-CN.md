# Alpha-2 · 高画质 three.js 游戏的第一项输出对照

[研发计划](engine-plan.zh-CN.md) · [曝光用法](../packages/engine/RENDERING.md) · [灯影水门](../examples/glow-lab/README.md)

## 画面目标

玩家从暗处看向发光物体时，应该能分辨灯芯、灯罩的颜色和周围光晕。作者可以沿用 three.js 的 `renderer.toneMapping` 和 `renderer.toneMappingExposure`。这次只处理线性 HDR、曝光和输出顺序。场景仍是程序化的风格化专项，水面亮条由模型构成，不用于证明写实材质、实时反射或大型游戏兼容性。

对照本地 three.js r188 源码 `9f7518675`。`src/renderers/WebGLRenderer.js` 在普通相机目标上跳过材质色调映射。`examples/webgl_postprocessing_unreal_bloom.html` 将泛光放在输出前。`examples/jsm/postprocessing/OutputPass.js` 在最终合成使用渲染器的曝光与色调映射设置。

此前开启 ACES 时，部分受光材质在写入泛光目标前已经压过高光。另一些 `toneMapped: false` 的灯芯则绕过了这次映射，合成后直接转换至 sRGB。现在相机渲染目标保留线性光照，在泛光叠加或调色后执行显示变换。复用已有的五次泛光绘制。HUD 在泛光合成后叠加，调色组件按原设计一起处理 HUD。透传到全屏后无法再逐材质关闭 ACES。屏幕输出为 sRGB，不涉及 HDR 屏幕输出。

## 结果与边界

使用 Apple M4。Web 使用浏览器 WebGPU，截图 1280 × 800。macOS 使用 QuickJS 和 Metal，截图 1920 × 1200。两端普通构建的 `game.js` 字节相同。带观测脚本的验证包独立生成，未采集性能数据。

| 检查 | 结果 |
| --- | --- |
| [灯影水门交互](../tools/three/reference/glow-lab.mjs) | 每端 13 项。切换雾、昼夜、侧视、光晕半径和曝光，核对实际渲染目标与 HUD 绘制 |
| [原版 three.js 色块](../tools/three/reference/hdr-output.mjs) | 每端 5 组 × 8 色块。对照浏览器原版 WebGLRenderer，中心像素的 RGB 通道最大绝对差为 0，自动化容差为 2 个 8 位色阶 |
| 默认效果 | 保持同一版示例和 UI，只切换引擎实现。关闭 ACES 时，两个平台各自的修正前后整张截图均无 RGB 像素变化 |
| 其他回归 | 两端调色与灯光专项各 9 项。林火守夜 5,160 步固定输入均获胜，24 击杀、角色 100、火塘 36。25 个入口通过类型检查，SDK 234 项、工具 59 项、Alpha-1 验收通过 |

色块使用发光强度 0、0.02、0.18、0.5、1、2、4、8。前四组曝光为 0、0.55、1、1.5，泛光强度为 0。第五组曝光为 0.55，提取阈值 1、增益 0.75。色块中央是均匀区域，归一化模糊不改变常量。对于这组最大线性颜色通道为 1 的发光色，参考端把强度设为 `I + max(0, I - 1) × 0.75`，再交给原版 three.js 映射。此项验证亮部合成与输出顺序，未验证三维场景整体像素对齐，也没有把现有模糊核等同于 UnrealBloomPass。

首次同机位对照还统计了日落视图中画面高度 15% 到 84% 范围内任一 RGB 通道达到 255 的像素数。曝光 1.0 时 Web 从 81,970 降至 4,949，macOS 从 184,362 降至 11,114。由于分辨率不同，仅在同一平台内对照。该指标用于找出高亮区域，不作为独立的画质评分。

## 复跑

按[宿主说明](../tools/three/native/README.md)与[浏览器说明](compare.md)准备本地 three.js r188、Rust、Node 与浏览器环境。在仓库根目录依次运行。

```sh
node tools/three/build.mjs
cargo tide play examples/glow-lab/main.ts --platform web
cargo tide play examples/glow-lab/main.ts --platform macos
node tools/three/reference/glow-lab.mjs all
node tools/three/reference/hdr-output.mjs all
node tools/three/reference/light-lab.mjs all
node tools/three/reference/emberwatch-fixed.mjs
```

实时样例按 T 或点击顶部按钮切换曝光。验证脚本打印结果位置，色块对照的 `photometry.json` 含各平台采样值。脚本生成当前实现的画面，历史同机位对照保存在本次验收包中。

下一项用真实材质资产检查车漆或装备的环境反射与清漆层。当前环境贴图输入仍以 RGBA8 全景图为主，`MeshPhysicalMaterial` 的清漆仍未实现。阴影接触、镜头移动中的稳定性、移动端质量降级与整款高画质 three.js 游戏的兼容性需另验。
