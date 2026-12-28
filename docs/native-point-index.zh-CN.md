# Alpha-2 · 静态点索引与自适应地形

[架构基线](architecture-rfc-v1.zh-CN.md) · [研发计划](engine-plan.zh-CN.md) · [道路高度场](native-roads.zh-CN.md) · [外部赛车回放](../tools/three/reference/hill.md)

## 查询道路采样点

```ts
import * as THREE from '@tide3d/three'

const route = new THREE.PointIndex2D(new Float64Array([-4, 1, 0, 2, 8, 3]))
const closest = route.nearest(2, 1)
const nearby = route.within(2, 1, 7)
const tile = route.nearestBatch(new Float64Array([2, 1, 7, 2]))
```

按点对传入平面坐标，例如地形使用 X、Z。索引在构造时保存快照，调用者可复用输入数组。构造时需要 1 到 1,048,576 个点，批量查询允许 0 到 1,048,576 个点。所有坐标绝对值最多 10 亿。半径必须是非负有限数。

- `nearest` 返回最近采样点在原输入中的下标，同距离选最早的点。`nearestBatch` 为每个查询点返回一个下标，顺序与查询一致。
- `within` 返回闭圆内所有点的下标，按原输入顺序排列，重复点保留。两种返回多个下标的接口都给出独立的 `Uint32Array`。
- 索引作用于离散采样点。需要投影到连续折线、生成有路肩的道路网格时用 [RoadProfile](native-roads.zh-CN.md)。

独立 Rust 入口为 [`tide3d::geometry::PointIndex2D`](../src/geometry/point_index.rs)。原生端在构造时建立平衡 k-d 树，批量最近点查询使用引擎的 Jobs。QuickJS 只持有索引方法，Rust 不持有脚本数组。Web 与没有新绑定的宿主采用同语义线性搜索，`isNative` 可区分。索引常驻成本随点数线性增加，大范围查询还需要为命中结果排序。

## Hillclimb 实际接入范围

在原测试入口的内存打包阶段替换一处索引构造表达式，[适配器](../tools/three/reference/hill-index.mjs)先按原网格的单元遍历顺序整理采样点引用。原版最近点查询逐级扩大搜索范围，山区远景需要检查大量空格子。现在由 Rust 搜索静态索引，结果仍交给原作投影函数。适配器不改变上游文件、采样密度、坡度计算、地形细分、材质或车辆。因下一次细分依赖前一次结果，当前逐次调用最近点与半径查询，未使用批量最近点 API。没有新绑定时沿用原游戏索引。

在准备好 [Hillclimb 本地依赖](../tools/three/reference/hill.md) 后从仓库根目录运行以下命令。每种模式使用独立目录。前两种适合比较，第三种只做校验。

```sh
node tools/three/build.mjs
cargo build --locked --release -p tide3d-js --bin tide-js
for mode in 0 1 verify
do
  TIDE_HILL_INDEX="$mode" sh tools/three/reference/desktop.sh hill macos
done
cargo test --locked -p tide3d --lib geometry_point_index
cargo test --locked -p tide3d-js --lib geometry_static_point_queries
node --test tools/three/native/geometry-world.test.mjs tools/three/reference/hill-index.test.mjs
```

- `0` 保留原索引，`1` 是默认原生测量路径。检查 `probe.terrainIndex.path` 应分别为 `original`、`rust`。旧宿主回退时为 `fallback`。观察 `stageMs` 与 `stageParts.terrainSubdivision`，这些时间发生在进入赛道前。
- `verify` 对每次查询额外调用原索引，逐项核对样本对象、距离和侧向偏移，半径查询同时核对数量和顺序。任一差异立即中止。只有这一模式的 `checkedQueries` 与 `checkedHits` 表示与原版做过交叉校验。

固定的 `d96aff3` 版本在 Apple M4、QuickJS、Metal 下用 640 × 400 离屏回放 36 步。全量校验覆盖 49,377 次最近点查询和 35,980 次半径查询，半径候选共 1,985,405 个。合计 85,357 次查询、2,034,782 个命中，顺序和数据均与原索引相同。三种模式的六个车辆状态快照逐值一致，末帧均有 289 次绘制、1,283 个实例。此处只验证几何查询与短程输入，随机生成的外观纹理仍可能随运行变化。
