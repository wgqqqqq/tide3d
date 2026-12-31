# Tide3D Forge — 程序化资产系统架构基线与 P0–P5 验收记录

**所属里程碑**　Alpha-3 候选方向（Procedural Assets 线）P0 + P0.5（Rust/Wasm PBR 加速）+ P1 + P2 + P3 + P4 + P5（离线烘焙格式与 CLI）首轮全链路落地。沿用 [RFC v1](architecture-rfc-v1.zh-CN.md) 与 [研发计划](engine-plan.zh-CN.md) 边界：单一 TypeScript 词汇、标准 `@tide3d/three` 对象输出、独立纯 Rust 核心（`tide3d::forge` 不依赖 JS 或 DOM）、按需子路径导出（`@tide3d/engine/forge`），同一份业务代码可在 WebGPU 与 macOS QuickJS + Metal 原生宿主运行。

## 1. 已交付能力全景（P0–P5）

| 阶段 | 模块 | 能力范围 |
| --- | --- | --- |
| P0.5 Rust 核心 | `src/forge.rs`、`packages/three/src/web.rs`、`packages/native-js/src/simulation.rs` | 纯 Rust（`#![forbid(unsafe_code)]`）7 类多通道 PBR 材质合成器（`paintedSteel`、`galvanizedSteel`、`weatheredConcrete`、`woodPlank`、`rubber`、`asphalt`、`rock`）与 `TFORGE1` 二进制离线烘焙档编解码 `BakedArchive`，同步暴露到 Wasm 与 QuickJS 宿主，纯 Rust 游戏亦可直接调用 |
| P0 基础设施 | `forge/seed.js`、`forge/cache.js` | 确定性 PRNG、参数规范化哈希、无缝平铺 2D fBm/Ridged/Worley 噪声；引用计数栈与预算淘汰缓存 `ForgeCache`；构建期清单 `exportBakeManifest()`（`tide3d-forge-bake-manifest` v1） |
| P0 L1 几何与材质 | `forge/geometry.js`、`forge/materials.js` | `Geometry.box/panel/cylinder/extrudeProfile/merge`、26 面 45° 倒角 `.bevel()`、3D 梯形波纹钢板 `.corrugate()`；7 种 PBR 预设自动优先走已加载烘焙档 → Rust/Wasm 合成 → 纯 JS 回退（逐通道误差 ≤ 3/255）；打包 ORM 单张复用三槽 + 湿润 `MeshPhysicalMaterial` clearcoat |
| P1 贴花与集装箱堆场 | `forge/decals.js`、`forge/parts.js`、`forge/assets.js` | 零 Canvas2D 纯像素工业喷漆标识与 `DecalAtlas`；L2 零件（`steelBeam`、`bolt`、`pipe`、`cornerCasting`、`hinge`、`lockingBar`、`hydraulicCylinder`）；`Assets.container`（3D 波纹板、外开双门与车厢地板、3 级自动 LOD、物理碰撞体）与 `Assets.containerYard`（1,000+ 实例堆场） |
| P2 港口机械与组合 | `forge/harbor.js` | `Assets.crane`（岸桥吊车：`rotateTo`/`setTrolley`/`setHoist`/`setPower`）、`Assets.warehouse`（波纹钢仓库：`openBays`/`closeBays`/`setPower`）、`Assets.freighter`（集装箱货轮：多层甲板货箱与海涌起伏）、`Assets.harbor`（参数化港口一键组合） |
| P3 建筑与城市设施 | `forge/urban.js` | `Assets.road`（湿润沥青路面、倒角人行道、车道虚线与斑马线）、`Assets.streetLight`（港口路灯与电源切换）、`Assets.building`（多风格高层建筑：裙房、纯像素亮暗窗格立面、屋顶机房、`setPower`/`attachPhysics`）、`Assets.district`（滨海港口街区综合组合） |
| P4 自然与海岸环境 | `forge/nature.js` | `Assets.tree`（松树/阔叶树）、`Assets.grove`（实例化林带）、`Assets.rock`（湿润苔藓海岸礁石）、`Assets.ocean`（多波叠加动态海面） |
| P5 构建期离线烘焙 | `forge/bake.js`、`tools/three/forge-bake.mjs`、`src/forge.rs` | `TFORGE1` 二进制烘焙档（Rust 与 JS 字节级兼容）；`tools/three/forge-bake.mjs` CLI 读取 manifest 用 Rust/Wasm 离线烘焙 `.tfb`；`loadBakedArchive(cache, bytes)` 运行期零合成直载（`backend: 'baked'`） |

## 2. Rust/Wasm PBR 加速实测对比（Apple M4，`tide-js --release`，640×400，4× MSAA）

**测试场景**：`examples/forge-container/main.ts`（1,002 台集装箱，3,100 实例）

| 指标 | 纯 JS 合成（QuickJS） | Rust 原生合成（QuickJS） | 变化 |
| --- | ---: | ---: | ---: |
| `startup.evalMs`（冷启动合成耗时） | `24,129 ms` | **`562 ms`** | **`42.9×` 提速** |
| 双端全流程验收总耗时（WebGPU 5 镜 + Metal 3 场景） | `79 s` | **`11 s`** | **`7.2×` 提速** |
| Native Metal 稳态 CPU 中位数（`hero-34`） | `3.18 ms` | `3.43 ms` | 同量级（53 draws） |
| Rust vs JS 像素最大通道差（全 7 种材质预设） | — | **`≤ 3 / 255`** | 数值等价 |

## 3. 三个双端样例的实测数据边界

| 样例 | 场景工作量 | 单文件包体 | Native Metal（640×400 4×MSAA） | WebGPU（1280×720） |
| --- | --- | ---: | --- | --- |
| [forge-container](file:///Users/user/workspace/tide3d-forge/examples/forge-container/main.ts) | 2 英雄箱 + L2 钢梁/管道 + **1,000 箱**堆场（3,100 实例） | `524 KB` | `startup.evalMs = 562 ms`；`53` draws；CPU 中位数 `3.43–4.06 ms`；堆场纹理 **`6.56 MiB`**（省 `2,438×`） | 5 视角零报错并目视核对 |
| [forge-harbor](file:///Users/user/workspace/tide3d-forge/examples/forge-harbor/main.ts) | `3` 岸桥 + `3` 仓库 + `2` 货轮（87 箱）+ `480` 堆场箱 | `522 KB` | `startup.evalMs = 833–910 ms`；`123–131` draws；CPU 中位数 `7.82–10.86 ms` | 4 视角零报错并目视核对 |
| [forge-district](file:///Users/user/workspace/tide3d-forge/examples/forge-district/main.ts) | `6` 栋建筑 + 双主干道 + `8` 路灯 + `48` 树 + `16` 礁石 + 动态海面 + `2` 岸桥 + `2` 仓库 + 货轮 + `240` 箱 | `539 KB` | `startup.evalMs = 950 ms`；`127–151` draws；CPU 中位数 `8.22–8.49 ms` | 4 视角零报错并目视核对 |

- **P5 离线烘焙 CLI 实测**：`tools/three/forge-bake.mjs` 将 `forge-district` 导出的 manifest 中 **78 项多通道 PBR 材质**用 Rust/Wasm 一次性烘焙为 `33.75 MiB` 的 `TFORGE1` 二进制文件，耗时 **`307.61 ms`**；单测证实加载烘焙档后 `Materials.*` 走 `backend === 'baked'`（零合成），像素与实时 Rust 合成逐字节一致。

## 4. 显式缺口与待验证项

1. **能力缺口**：通用 CSG 布尔运算、任意网格自动减面（QEM）、烘焙档纹理压缩（如 KTX2/BC7/ASTC）与 `WorldPartition` 大世界流送自动按格加载 `.tfb` 分片尚未接入。
2. **测试口径**：当前覆盖 Rust 单测 + Clippy、JS/Wasm 逻辑与物理单测、全仓严格 TS 检查、无头 WebGPU（1280×720）与 Apple M4 无头 QuickJS + Metal（640×400 4×MSAA）。桌面交互窗口长测与 iOS/Android 真机帧率/功耗留待独立验收。

## 5. 可复跑验证命令

```sh
# 1. Rust 单测与 Clippy 严格检查
cargo test --locked -p tide3d --lib forge::
cargo clippy --locked -p tide3d --lib -- -D warnings

# 2. 重建 Wasm 与原生 release 宿主
node tools/three/build.mjs
cargo build --locked --release -p tide3d-js --bin tide-js

# 3. 全套 Forge P0-P5 + 现有程序化/Prefab/HLOD/Detail/Atmosphere/SceneAsset 单测（52/52）
node --test packages/engine/forge.test.mjs packages/engine/procedural.test.mjs packages/engine/prefabs.test.mjs packages/engine/hlod.test.mjs packages/engine/detail.test.mjs packages/engine/atmosphere.test.mjs packages/engine/scene-asset.test.mjs

# 4. 全仓严格 TypeScript 校验
node tools/three/sdk-usage.mjs

# 5. 三组双端离屏渲染与 P5 离线烘焙 CLI 验收
TIDE_JS_BIN="$PWD/target/release/tide-js" node tools/three/reference/forge-container.mjs
TIDE_JS_BIN="$PWD/target/release/tide-js" node tools/three/reference/forge-harbor.mjs
TIDE_JS_BIN="$PWD/target/release/tide-js" node tools/three/reference/forge-district.mjs
```
