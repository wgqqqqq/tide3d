# 塔卫二 · 协议锚点

同一份 [main.ts](main.ts) 绘制原创工业高地。实例化设备、线缆、晶簇、草甸、三层山体及天空由代码生成。金属环境照明来自仓库已有的 [Ferndale Studio 04](https://polyhaven.com/a/ferndale_studio_04)（CC0）。《明日方舟：终末地》官方配图只作美术参考，没有导入游戏资产。

## 运行与操控

```sh
cargo tide play examples/talos-anchor/main.ts --platform web
cargo tide play examples/talos-anchor/main.ts --platform macos
```

| 按键 | 操作 |
| --- | --- |
| `1` 到 `4` | 基地全景、晶簇、俯瞰、反应塔 |
| `Space` 和 `R` | 开关运镜、重置到主视角 |
| `WASD`、`Q/E`、左右方向键 | 漫游、升降和转向，按住 Shift 加速 |
| `M`、`I`、`H` | 平面反射、环境光、阴影 |
| `B`、`G` | 辉光、调色 |
| `O`、`F` | Tide3D 的 GTAO、体积雾 |

## 原版 WebGPU 同机位对照

使用本地 three.js r188 固定提交、Chrome、Playwright 和 macOS Metal。构建后直接打开 `target/talos-hdr/index.html`。可选的运动对照需要 FFmpeg 和 libx264。先生成视频再构建页面即可在页面里看到视频链接。

```sh
export THREE_DIR="$HOME/workspace/three.js"
node tools/three/build.mjs
cargo build --locked --release -p tide3d-js --bin tide-js
node tools/three/reference/talos-motion.mjs
node tools/three/reference/talos-compare.mjs all
```

主对照在相同的 144 个 60 Hz 步进后固定镜头。原版使用 three.js 的 SSRNode、GTAONode、depthAwareBlur、BloomNode 和 ACES，GLSL 天空由 WebGL 2 预绘。本例测量钩子将 Tide3D 改为对应的屏幕空间反射配置。1280 × 800 同时保留 Tide3D WebGPU 和 Metal，2560 × 1600 保留原版 WebGPU 和 Metal。展示档沿用默认湿面反射、GTAO、体积雾、辉光、调色、ACES 和 FXAA。

支持单独运行 `capture`、`high`、`gallery`。单独生成画廊前还需运行 `node tools/three/reference/hallway-control.mjs`。若有改动前的 Metal 截图，可用 `TALOS_BEFORE=/path/to/macos` 指向含四个同名机位的目录，启用前后对照。原图与本轮构图不同。详情见[实验与限制](../../docs/alpha-2-industrial.zh-CN.md)。

## 共享后处理的 WebGL 2 对照

`talos-showcase` 用 r188 WebGL 2 加载同一套 Engine 颜色步骤。此组截图和环绕测试统一使用普通平面反射并关闭湿面法线、GTAO 和体积雾。实时页面仍按渲染器能力开启对应效果。

```sh
cargo build --locked --release -p tide3d-js --example offscreen-throughput
TALOS_SHOWCASE_OUT=target/hdr-shared node tools/three/reference/talos-showcase.mjs all
python3 -m http.server 47855 --bind 127.0.0.1 --directory target/hdr-shared/gallery
```
