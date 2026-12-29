# 三个可交互的高画质样例

在仓库根目录使用 `cargo tide play examples/apex-drive/main.ts --platform web`，将平台改为 `macos` 可打开原生窗口。也可以替换入口目录。按键 I、M、H 分别切换环境照明、实时平面反射、方向光阴影。R 重置视角或车辆。实际操作见各样例说明。

| 样例 | 玩法与观察点 |
| --- | --- |
| [雨巷](../neon-rain/README.md) | 在夜市中步行，比较车辆、雨滴和灯牌在地面上的运动 |
| [弧光试车道](../apex-drive/README.md) | 静置时自动展示，C 换漆，W 开始驾驶，观察清漆高光、方向变化和车轮旋转 |
| [翠境星门](../verdant-reach/README.md) | 沿桥靠近水晶，观察遗迹打开和周围九块林地的生成与卸载 |

[共享入口](runtime.ts)处理窗口尺寸、按键、60 Hz 固定步、HDR 环境图和相机输出。场景仅创建 three.js 对象并返回更新函数。`wetMirror` 是这组样例的辅助函数。独立项目可以直接创建 [PlanarReflection](../../packages/engine/RENDERING.md)。[实测与复跑](../../docs/alpha-2-showcases.zh-CN.md)包括原版 WebGLRenderer 和两个 Tide3D 宿主。

## 素材与再生成

三组场景、车辆和表面数据贴图由本项目代码生成。光照使用下列 Poly Haven 全景图，按 [CC0 条款](https://polyhaven.com/license)使用。从本地 three.js 提交 `9f75186752b0f456519e854f49f326e368bfa956` 的 `examples/textures/equirectangular` 读取 1K HDR 文件。运行样例无需联网或下载素材。

| 二进制 | HDR 源 |
| --- | --- |
| `night.bin` | [Pedestrian Overpass](https://polyhaven.com/a/pedestrian_overpass) · `pedestrian_overpass_1k.hdr` |
| `studio.bin` | [Ferndale Studio 04](https://polyhaven.com/a/ferndale_studio_04) · `ferndale_studio_04_1k.hdr` |
| `forest.bin` | [Spruit Sunrise](https://polyhaven.com/a/spruit_sunrise) · `spruit_sunrise_1k.hdr` |

在仓库根目录执行 `THREE_DIR=../three.js node tools/three/reference/probes.mjs` 可重建。使用 HDRLoader 解码为浮点，在线性空间取区域平均，输出北极行在前的 256 × 128 RGBA16F 小端数据。每张图 256 KiB，Alpha 恒为 1。共享入口的三个静态导入使每个独立包都携带三张图。运行中仅使用所选环境。实际项目宜只导入所需全景。
