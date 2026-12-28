# 原生程序化几何生成

Alpha-2 / P0 将常见几何的坐标、法线、UV、索引与材质分组一起交给 Rust 生成。它与[已存在的几何预处理](native-geometry.zh-CN.md)分开计数。游戏无需更改构造器。

```ts
import * as THREE from '@tide3d/three';

const body = new THREE.CylinderGeometry(0.2, 0.6, 1.2, 14, 4);
const terrain = new THREE.PlaneGeometry(40, 40, 128, 128);
console.log(THREE.geometryStats());
```

纯 Rust 可直接调用 `tide3d::geometry::PrimitiveMesh` 的 `plane`、`cuboid`、`sphere` 和 `cylinder`，例如 `PrimitiveMesh::plane([40., 40.], [128, 128])`。结果为独立的三组 f32 顶点属性、u32 索引及从零开始的材质分组，无 GPU 或脚本依赖。角度使用弧度，参数对依次表示起点与扫过的角度。上半径为零的柱体可用作圆锥。

## 兼容范围

- Hillclimb 上游的 `src` 中使用 `new THREE.*Geometry(` 的静态调用位置有 38 个 Box、30 个 Cylinder、9 个 Plane、5 个 Cone、4 个 Sphere。OX Alpha 对应的 Box、Cylinder、Plane 和 Sphere 分别有 9、9、4、5 个。这些是源码调用点数量，实际生成次数看 `geometryStats().generated`。
- 原生打包器在内存中转换固定的 three.core.js r188，为四个构造器在设置 `parameters` 后添加可选钩子。Cone 通过继承 Cylinder 复用该路径。构造器、继承关系、类名、属性类型、克隆和原始参数均由 three.js 保留。未修改游戏、three.js 源文件或单独发布的 Web SDK。
- 同一打包脚本在无原生绑定的 Web 宿主仍走原构造器。其他版本的 three.core、平面或盒体等的零分段、零高度柱体、特殊参数或超过 1,048,576 顶点的网格走 JS。r188 源文件布局不匹配会在构建时报告错误。Rust 分配上限只约束加速路径。
- 原生 QuickJS 用一次调用生成整块网格，单次生成在调用线程同步完成。返回的 TypedArray 直接交给原版属性对象，索引最大值达到 65535 时使用 Uint32Array。构造次数、顶点数与生成耗时分别记录为 `generated`、`generatedVertices`、`generationMilliseconds`，均为本次运行累计值。生成耗时覆盖绑定调用及属性安装，排除 JS 基类和参数初始化。
- 其他构造器、程序化噪声、路网采样、地形侵蚀与游戏逻辑仍在 JS。动态变形后的法线与包围体使用已有独立路径。

## 复测

仓库根目录下运行，需要 `tools/three/native` 的 npm 依赖及与 SDK 配套的 `target/tide3d-three/three.core.js`，也可用 `THREE_DIR` 指定 three.js r188 检出目录。

```sh
CARGO_BUILD_JOBS=1 cargo test --locked -p tide3d-js -p tide3d --lib geometry_ -- --include-ignored --nocapture
```

测试对比同一 QuickJS 上安装钩子前后的结果，覆盖 9 个样本，包含部分球面、开口与封口柱体、零半径、子类、克隆和非数字回退。浮点属性绝对误差上限 0.000001，索引、属性类、材质组、参数和构造器身份一致。另测 16 位索引重启值边界及超限请求。

Apple M4 / macOS 单次本地抽查。每轮顺序构造 16×16×16 分段盒、32×12 分段圆柱、64×32 分段球和 32×32 分段平面，共 5,527 个顶点。使用单调时钟包围四次完整构造，各预热一次再取三轮中位数。`geometry_sdk` 输出中对应 `generationBefore`、`generationAfter`。

| CPU 生成耗时 | QuickJS 原构造器 | QuickJS 调 Rust |
| --- | ---: | ---: |
| 上述 cargo test 调试构建 | 46.54 ms | 2.82 ms |
| 独立 QuickJS release 驱动 + Rust opt-level 3 | 9.05 ms | 0.156 ms |

表格列出首次测试。独立优化驱动共运行三次，三次中位数范围分别为 6.65–16.48 ms 和 0.156–0.425 ms。优化版使用相同的 `tools/three/native/geometry-probe.mjs` 脚本进行本地抽查，可将上述命令附加 `--release` 到 `--lib` 前复测优化构建。少量 CPU 样本受系统负载影响，未包含渲染、GPU 上传、画质、整局启动时间或 FPS。
