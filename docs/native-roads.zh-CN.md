# Alpha-2 · 用折线批量构建道路地形

[程序化地形](native-world.zh-CN.md) · [Hillclimb 运行方式](../tools/three/reference/hill.md)

## 一次调用生成完整地块

```ts
import * as THREE from '@tide3d/three'

const ground = THREE.heightfieldGeometry(128, 128, {
  origin: [-64, -64],
  segments: 128,
  seed: 17,
  road: {
    points: new Float32Array([-64, 4, -12, 0, 6, 8, 64, 9, 24]),
    width: 7.2,
    shoulder: 4,
  },
})
scene.add(new THREE.Mesh(ground, new THREE.MeshStandardMaterial({ color: 0x659262 })))
```

`points` 顺序存放世界空间 X、Y、Z，至少 2 点，最多 65,537 点。坐标绝对值不超过 10 亿。每条线段在 XZ 平面投影到网格，按投影位置线性插值 Y。重复的 XZ 坐标会跳过，至少保留一段。多条线段交叉时取最近一段，等距时以输入顺序为准。单层高度图无法表达立交和隧道。

`width` 为全宽，最小 0.000001。`shoulder` 为每侧过渡带宽度，默认为 0。两者上限均为 10 亿。道路内使用折线高程，路肩沿距离平滑过渡到原始地形。可同时传入 `heights`。输入数组保持原样，结果为普通的 `BufferGeometry`。道路宽度应大于采样间距，避免细窄道路在低精度网格中消失。

原生端按线段包围盒构建二叉空间索引，先剔除距离过远的子树，再对候选线段求最近点。采样沿用 Jobs，之后生成法线、UV 和三角形索引。计算噪声地形时，网格外的一圈样本也会投影到道路，保证等分辨率邻块边缘法线一致。原生宿主的 `geometryStats()` 累计记录传入线段数 `roadSegments`、输出顶点总数 `roadVertices` 和包含道路的全部地形耗时 `heightfieldMilliseconds`。Web 和缺少绑定的宿主使用 JS，按每段扩张后的网格矩形裁剪。两条路径独立实现同一投影规则。

JS 每次调用重建索引。Rust 可跨地块复用同一份只读索引，也可以单独查询高程。

```rust
use tide3d::{geometry::{Heightfield, RoadProfile}, world::Jobs};

let road = RoadProfile::new(&[0., 2., 10., 128., 8., 42.], 7.2, 4.).unwrap();
let jobs = Jobs::new(4).with_grain(8192);
let tile = Heightfield { segments: 128, ..Default::default() };
let mesh = tile.mesh_with_road(jobs, None, &road).unwrap();
let y = road.elevation(64., 26., 0.);
assert_eq!(y, 5.);
```

## Hillclimb 实测与适用范围

本机 Apple M4，QuickJS 与 Metal 离屏宿主，640 × 400。使用原游戏 d96aff3 的 Borbera Sprint 全地形模式，在回放前对 CPU 建场细分计时一次。`rebuildTrack` 共 38.065 秒。其中地形构建到细分循环结束用时 33.495 秒，约 88%。创建高度索引 0.214 秒，道路和道具 1.167 秒，地形分块 0.457 秒，河流 0.846 秒，植被 1.199 秒，堤岸 0.687 秒。

建场时仅统计 `sampleAt` 中的查询，记录到 35,980 次最近查询，合计 13.135 秒。半径查询返回 1,985,405 个候选，耗时 1.941 秒。两次偏移采样计算坡度共接收 3,970,810 个候选，耗时 4.535 秒。这些时间包含在建场各阶段内。计时点仅在本地测试打包时插入内存，保留原游戏函数和磁盘文件。默认报告 `probe.stageParts`，设置 `TIDE_HILL_STAGES=1` 后另有 `probe.samplesProfile`。细分计时有额外开销。

独立的 CPU 几何测试不使用 GPU，取同版本赛道 1,941 个采样点，给新接口传入 128 × 128 段的平底高度图、7.2 宽道路和 12 宽路肩。五次独立 release 测试进程的中位数为 QuickJS 回退 23.96 ms、原生 Rust 路径 0.759 ms。计时含地形网格、法线、索引和 JS 结果封装，排除读入赛道和整理输入。对比覆盖 16,641 个顶点的位置、法线、UV 和索引，属性容差为 1e-6。

**新接口需要显式调用。** 上游仍使用自己的自适应三角网格、多候选加权和地表材质规则。独立测试只共享赛道采样数据，不能据此推算原游戏启动时间或帧率增益。后续若要保留原始地形语义，需要独立验证批量近邻查询、候选顺序和高度混合。

```sh
cargo test --locked -p tide3d --lib geometry_
node --test tools/three/native/geometry-world.test.mjs
THREE_DIR=../three.js TIDE_HILL_ROUTE=../hillclimb \
  cargo test --locked --release -p tide3d-js --lib geometry_ -- --include-ignored --nocapture
TIDE_HILL_STAGES=1 node tools/three/reference/hill-native.mjs ../hillclimb
```

省略 `TIDE_HILL_ROUTE` 时，几何测试自动生成等点数的折线，无需外部游戏。传入路径时要求本地仓库版本固定且工作树干净。测试数据仅在进程内使用。
