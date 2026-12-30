# 风鳞 · Kinetic

一张由独立鳞片组成的动态曲面。示例只导入 `@tide3d/three`，基准宿主可把同一导入映射到原版 three.js r188。无需外部资产或浏览器对象。

```js
import { createKinetic } from './kinetic.js';

const draw = createKinetic(renderer);
renderer.setAnimationLoop((ms) => draw(ms / 1000));
```

固定工作量为 50 个 `InstancedMesh`，每批 100 个实例，共享六面折片几何体，使用 11 种标准 PBR 材质、两盏方向光和一盏半球光。默认在 Tide3D 上绑定一次 `TransformBatch`，每帧只更新绝对时间。原版 three.js 或显式 `createKinetic(renderer, 5000, false)` 每帧由脚本生成 5,000 个矩阵，调用 `setMatrixAt` 后按批设置 `needsUpdate`。各宿主都关闭批次视锥剔除。时间是绝对秒数，重复同一时刻得到相同姿态。

[三路无头测量与图像对照](../../tools/compare/lumen/README.md)把应用更新、桥接和渲染计入完整路径。独立的 [Rust 对照](transform.rs) 只复算矩阵，输出到已分配的连续数组，控制脚本检查三个时刻的逐元素误差。该独立程序不参与帧率测量。实际渲染使用通用的 [Rust 批量变换程序](../../crates/tide3d-core/src/transform_program.rs)，样例的波形全部由 JS 定义。

从仓库根目录运行，使用本地 r188 和稳定版 Rust。

```sh
node --test examples/kinetic/*.test.mjs
node examples/kinetic/transform.mjs
```

[实测记录](../../docs/alpha-2-rendering-47.zh-CN.md) · [游戏代码](kinetic.js) · [矩阵参考与逐项验证](transform.mjs)
