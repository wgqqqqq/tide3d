# 原生几何预处理

Alpha-2 把程序化地形和批量网格常用的法线、包围盒和包围球计算接入 Rust。Hillclimb 等游戏维持原有的 `BufferGeometry` 调用。这里的验证仅覆盖 CPU 几何计算，整局表现需要另外测量。

## 用法和边界

- Rust 直接调用 `tide3d::geometry::vertex_normals(jobs, &xyz, Triangles::U16(&indices))` 和 `tide3d::geometry::bounds(jobs, &xyz, true)`。`xyz` 是紧密排列的 f32 坐标，也支持 `Triangles::U32` 和无索引的 `Triangles::Flat`。`jobs` 可用 `tide3d::world::Jobs::serial()` 或 `Jobs::new(4)`，无需 JS 或 GPU。
- 引入 `@tide3d/three` 后，原生图形和纯逻辑宿主默认加速至少 128 个顶点的普通 Float32 三分量属性。每次调用以 TypedArray 提交整个操作，原有 normal 属性可以复用，计算后递增版本。`geometryStats()` 提供本次运行累计调用次数、处理顶点数和毫秒数。同一顶点参与多个操作会重复计数。
- 大网格以 8192 行为粒度，原生宿主最多使用 4 个参与线程。并行计算面向量，按索引原始顺序累加并逐次舍入至 f32，随后并行归一化。包围盒按块归约，包围球额外遍历一遍求距盒中心的最大距离。QuickJS 同步等待结果，工作线程不调用 JS。
- Web、小网格、交错或归一化属性继续使用 three.core。带位置变形目标的包围体继续使用 three.core。游戏自己的噪声、采样、赛道拼接和区块管理仍由 JS 执行。这里没有改动任何游戏源码。

## 复测

在仓库根目录运行。最后一项需要 `tools/three/native` 已安装 npm 依赖，`THREE_DIR` 指向匹配版本的 three.js 检出目录。省略变量时使用 `target/tide3d-three/three.core.js`。

```sh
export CARGO_BUILD_JOBS=1
cargo test --locked -p tide3d --no-default-features --lib geometry::tests::geometry_
cargo test --locked -p tide3d-js -p tide3d --lib geometry::tests::geometry_
THREE_DIR=../three.js cargo test --locked -p tide3d-js --lib geometry_sdk -- --ignored --nocapture
```

Apple M4、macOS、QuickJS，同一块 129 × 129 顶点的起伏平面，32,768 个索引三角形。每轮依次重算法线、包围盒和包围球。两条路径各预热 1 次，再测 3 次，取主线程经过时间中位数。使用宿主单调时钟，包含跨语言调用和写回。

| 采样范围 | three.core 在 QuickJS 中 | Rust 加速后 |
| --- | ---: | ---: |
| 上述 cargo test 无优化调试构建 | 846.20 ms | 9.76 ms |
| 独立优化内核抽查，Rust opt-level 3，QuickJS release | 145.85 ms | 0.69 ms |

第二行通过独立的本地 Rust 驱动加载同一 `tools/three/native/geometry-probe.mjs` 生成的脚本，仅供量级参考。可在上述最后一条命令加入 `--release` 复测优化构建。两次均逐分量核对法线、包围盒与球，并验证法线属性复用、版本和变形目标回退。测试不对耗时作断言。三次短样本受机器负载影响，未包含地形生成、GPU 上传、绘制或显示，没有画面分辨率和 FPS。不能据此推算真实游戏的启动时间或跨平台加速比。
