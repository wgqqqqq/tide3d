# Alpha-2 · 程序化地形与网格变换

[研发计划](engine-plan.zh-CN.md) · [基础图元](native-primitives.zh-CN.md) · [分页地形](terrain.md)

## 生成世界的一块地形

```ts
import * as THREE from '@tide3d/three'

const ground = THREE.heightfieldGeometry(128, 128, {
  origin: [-64, -64],
  segments: 128,
  seed: 17,
  amplitude: 12
})
scene.add(new THREE.Mesh(ground, new THREE.MeshStandardMaterial({ color: 0x659262 })))
```

返回标准 `BufferGeometry`，包含位置、法线、UV 和索引。Y 轴向上，原点参数指定网格最小 X、Z，默认为 [0, 0]。移动到相邻格时，原点加宽度或深度即可。顶点位置已包括原点，避免对网格再加同样的平移。

默认用四层值噪声生成起伏。相邻分块使用相同的种子、参数和网格间距时，采样范围沿四边多出一格，用中心差分计算边缘法线。多余采样点不进入绘制网格。几何属性使用 Float32，大坐标时应考虑浮动原点。不同细节层之间还需要拼缝处理。

| 参数 | 默认值 | 约束或含义 |
| --- | --- | --- |
| width、depth | 必填 | 各为 0.000001 到 10 亿 |
| segments | 64 | 两个方向各 1 至 1,023 段，顶点数为 (segments + 1)² |
| origin | [0, 0] | 两个分量绝对值不超过 10 亿 |
| seed | 0 | 无符号 32 位整数 |
| amplitude | 8 | 高度振幅，0 到 10 亿 |
| frequency | 0.03 | 每单位长度的基础频率，0 到 1,024 |
| octaves | 4 | 1 至 12 层，每层频率加倍，权重减半 |
| heights | 省略 | 可选 Float32Array。提供后按原始高度建网格，跳过噪声采样 |

外部高度图按行排列，先递增 X，再递增 Z。所有高度必须有限。网格边界采用单边差分，独立导入的地块需要自行保证接缝处的坡度一致。构造完成后可复用输入数组。

```ts
const ramp = THREE.heightfieldGeometry(2, 4, {
  segments: 1,
  heights: new Float32Array([0, 2, 0, 2])
})
```

原生宿主用一次绑定调用完成采样和建网格，噪声计算按现有 Jobs 预算分配给最多四个参与线程。Web 和没有绑定的宿主使用 JS 回退。两条实现采用相同哈希、插值和 Float32 高度边界。Rust 核心可单独调用。

```rust
use tide3d::{geometry::Heightfield, world::Jobs};

let tile = Heightfield {
    origin: [-64., -64.],
    size: [128., 128.],
    segments: 128,
    seed: 17,
    amplitude: 12.,
    ..Default::default()
};
let mesh = tile.mesh(Jobs::new(4), None).unwrap();
```

## 现有 three.js 应用

保留原有 `geometry.applyMatrix4(matrix)`、`translate`、`rotateX` 等调用。宿主直接加速 `BufferAttribute.applyMatrix4` 与 `applyNormalMatrix` 的稠密三分量 Float32 流，每流至少 16 个元素。Rust 在 f64 下计算透视除法和法线归一化。JS 将结果写回原有数组，保留原有对象身份，版本更新及包围体重算仍由 three.js 处理。非标准读写器、归一化属性和其他布局走原路径。

`THREE.geometryStats()` 的 `transforms`、`transformedVertices`、`transformMilliseconds` 累计原生属性变换。位置和法线分开计数。`heightfields`、`heightfieldVertices`、`heightfieldMilliseconds` 累计显式请求的原生高度网格。单个网格的生成仍会同步等待。第三方项目自己的地形、路网和侵蚀函数仍由脚本执行，原生网格微基准不能代表这些游戏的启动时间。

## 验证

```sh
cargo test --locked -p tide3d --lib geometry_
THREE_DIR=../three.js cargo test --locked --release -p tide3d-js --lib geometry_ -- --include-ignored --nocapture
node --test tools/three/native/geometry-world.test.mjs
```

Rust 测试覆盖串行与并行一致性，相邻地块边缘位置和法线，外部斜坡，长度、范围和非有限值检查。无绑定的 Node 测试核对普通属性编辑、索引重启值边界和输入隔离。QuickJS 探针在同一进程先测 JS 再测原生，使用 128 × 128 段、五层噪声和带透视项的非均匀变换，检查属性类型、索引、对象身份、自定义写入器回退及 0.000001 的数值容差。`world.gridMs` 和 `world.transformMs` 分别是生成与变换的单次墙钟耗时，数组顺序为 JS、Rust。此检查没有 GPU 和上屏计时。
