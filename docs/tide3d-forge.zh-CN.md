# Tide3D Forge — 程序化资产系统架构基线与验收记录（v1 + v2）

**所属里程碑**　Alpha-3 候选方向（Procedural Assets 线）P0–P5 首轮落地 + v2 补齐（通用 CSG 布尔运算、QEM 任意网格减面、BC7/KTX2 4:1 压缩烘焙与 `TFORGE2`、`WorldPartition` 按格 `.tfb` 流送、桌面交互窗口长测及 iOS/Android 模拟器实机验证）。沿用 [RFC v1](architecture-rfc-v1.zh-CN.md) 与 [研发计划](engine-plan.zh-CN.md) 边界：单一 TypeScript 词汇、标准 `@tide3d/three` 对象输出、独立纯 Rust 核心（`tide3d::forge` / `forge_mesh` / `forge_ktx2` 不依赖 JS 或 DOM）、按需子路径导出（`@tide3d/engine/forge`），同一份业务代码可在 WebGPU、macOS 桌面窗口、iOS 与 Android 原生宿主运行。

## 1. 已交付能力全景

| 阶段 | 模块 | 能力范围 |
| --- | --- | --- |
| Rust 核心（材质 + 网格 + 压缩） | `src/forge.rs`、`src/forge_mesh.rs`、`src/forge_ktx2.rs`、`packages/three/src/web.rs`、`packages/native-js/src/simulation.rs` | 纯 Rust（`#![forbid(unsafe_code)]`，零新增 Cargo 依赖）：① 7 类多通道 PBR 材质合成器；② BSP 树通用 3D CSG 布尔运算（`union`/`subtract`/`intersect`）；③ Garland & Heckbert QEM 任意网格自动减面（带顶点焊接、边界保护、法线翻转拒绝、UV 线性插值）；④ Khronos 规范 BC7 Mode 6 编码/解码器与 KTX2 v2.0 容器封装；⑤ `TFORGE1`（RGBA8）与 `TFORGE2`（BC7 4:1）双版本向后兼容烘焙档；同步暴露到 Wasm 与 QuickJS 宿主 |
| P0 基础设施 | `forge/seed.js`、`forge/cache.js` | 确定性 PRNG、参数规范化哈希、无缝平铺 2D fBm/Ridged/Worley 噪声；引用计数与预算淘汰缓存 `ForgeCache`；构建期清单 `exportBakeManifest()`（`tide3d-forge-bake-manifest` v1） |
| P0/v2 L1 几何与材质 | `forge/geometry.js`、`forge/materials.js` | `Geometry.box/panel/cylinder/extrudeProfile/merge`、26 面 45° 倒角 `.bevel()`、3D 梯形波纹钢板 `.corrugate()`、**链式 CSG `.union()` / `.subtract()` / `.intersect()`、QEM `.simplify(ratio \| { targetTriangles })`**；7 种 PBR 预设自动优先走已加载烘焙档 → Rust/Wasm 合成 → 纯 JS 回退（逐通道误差 ≤ 3/255）；打包 ORM 单张复用三槽 + 湿润 clearcoat |
| P1 贴花与集装箱堆场 | `forge/decals.js`、`forge/parts.js`、`forge/assets.js` | 零 Canvas2D 纯像素工业喷漆标识与 `DecalAtlas`；L2 零件（`steelBeam`、`bolt`、`pipe`、`cornerCasting`、`hinge`、`lockingBar`、`hydraulicCylinder`）；`Assets.container`（3D 波纹板、外开双门与车厢地板、3 级自动 LOD、物理碰撞体）与 `Assets.containerYard`（1,000+ 实例堆场） |
| P2 港口机械与组合 | `forge/harbor.js` | `Assets.crane`（`rotateTo`/`setTrolley`/`setHoist`/`setPower`）、`Assets.warehouse`（`openBays`/`closeBays`/`setPower`）、`Assets.freighter`（多层甲板货箱与海涌起伏）、`Assets.harbor`（参数化港口一键组合） |
| P3 建筑与城市设施 | `forge/urban.js` | `Assets.road`、`Assets.streetLight`、`Assets.building`、`Assets.district`（滨海港口街区综合组合） |
| P4 自然与海岸环境 | `forge/nature.js` | `Assets.tree`、`Assets.grove`、`Assets.rock`、`Assets.ocean`（多波叠加动态海面） |
| P5/v2 离线压缩烘焙与分区流送 | `forge/bake.js`、`forge/streaming.js`、`tools/three/forge-bake.mjs` | `TFORGE2`（默认 BC7 4:1 压缩）与 `TFORGE1`（RGBA8）烘焙档读写、独立 `.ktx2` 导出（`--codec bc7\|rgba8 --ktx2-dir <dir>`）；`bakeCellArchives()` 与 `streamForgeCells()` 联动 `WorldPartition` / `streamPartition` 按格加载/卸载 `.tfb` 分片，离格自动释放 `ForgeCache` 租约（10 轮往返单测 `activeLeases === 0`） |

## 2. Rust/Wasm 加速与 BC7/KTX2 压缩实测

### 2.1 PBR 合成加速（Apple M4，`tide-js --release`，640×400，4× MSAA）

**测试场景**：`examples/forge-container/main.ts`（1,002 台集装箱，3,100 实例）

| 指标 | 纯 JS 合成（QuickJS） | Rust 原生合成（QuickJS） | 变化 |
| --- | ---: | ---: | ---: |
| `startup.evalMs`（冷启动合成耗时） | `24,129 ms` | **`562 ms`** | **`42.9×` 提速** |
| 双端全流程验收总耗时（WebGPU 5 镜 + Metal 3 场景） | `79 s` | **`11 s`** | **`7.2×` 提速** |
| Native Metal 稳态 CPU 中位数（`hero-34`） | `3.18 ms` | `3.43 ms` | 同量级（53 draws） |
| Rust vs JS 像素最大通道差（全 7 种材质预设） | — | **`≤ 3 / 255`** | 数值等价 |

### 2.2 离线烘焙 `TFORGE1` vs `TFORGE2 (BC7)` + `.ktx2` 实测

**测试输入**：`examples/forge-district/main.ts` 导出的 **78 项多通道 PBR 材质**（156 张 256×256 纹理：BaseColor + ORM）

| 格式 | 产物大小 | 压缩比 | 烘焙耗时（Node + Wasm） | 质量边界 |
| --- | ---: | ---: | ---: | --- |
| `TFORGE1`（RGBA8） | `33.75 MiB` | `1.0×` | `307.61 ms` | 逐字节无损 |
| `TFORGE2`（BC7 Mode 6）+ 156 份 `.ktx2` | **`8.44 MiB`**（`8,850,890 B`） | **`4.0×`** | `746.95 ms` | PSNR > 34 dB，Khronos KTX2 v2.0 规范头（`VK_FORMAT_BC7_UNORM_BLOCK = 145`） |

## 3. 分层验证与性能边界（逻辑 / 离屏 / 桌面交互窗口 / 移动端模拟器）

> **边界说明**：以下严格区分“离屏渲染（`tide-js`）”、“桌面交互窗口（`tide-view`）”与“移动端模拟器（iOS Simulator / Android Emulator）”口径。

### 3.1 离屏参考渲染（WebGPU 1280×720 + Apple M4 Metal 640×400 4×MSAA）

| 样例 | 场景工作量 | 单文件包体 | Native Metal 离屏（640×400 4×MSAA） | WebGPU（1280×720） |
| --- | --- | ---: | --- | --- |
| [forge-container](file:///Users/user/workspace/tide3d-forge/examples/forge-container/main.ts) | 2 英雄箱 + L2 钢梁/管道 + **1,000 箱**堆场（3,100 实例） | `524 KB` | `startup.evalMs = 562 ms`；`53` draws；CPU 中位数 `3.43–4.06 ms`；堆场纹理 **`6.56 MiB`**（省 `2,438×`） | 5 视角零报错并目视核对 |
| [forge-harbor](file:///Users/user/workspace/tide3d-forge/examples/forge-harbor/main.ts) | `3` 岸桥 + `3` 仓库 + `2` 货轮（87 箱）+ `480` 堆场箱 | `522 KB` | `startup.evalMs = 833–910 ms`；`123–131` draws；CPU 中位数 `7.82–10.86 ms` | 4 视角零报错并目视核对 |
| [forge-district](file:///Users/user/workspace/tide3d-forge/examples/forge-district/main.ts) | `6` 栋建筑 + 双主干道 + `8` 路灯 + `48` 树 + `16` 礁石 + 动态海面 + `2` 岸桥 + `2` 仓库 + 货轮 + `240` 箱 | `539 KB` | `startup.evalMs = 950–995 ms`；`151` draws / `1,090` 实例；P50 `9.82 ms` / P95 `12.14 ms` / P99 `12.26 ms`；QuickJS 结束堆 `47.46 MB`；稳态纹理上传 `0` | 4 视角零报错并目视核对 |

### 3.2 桌面交互窗口长测与移动端模拟器实测（`TIDE_GAME_SAMPLE=1`，每窗 120 帧采样）

| 宿主与硬件环境 | 测试样例 | 渲染后端与分辨率 | 实测帧率 / 帧时（120 帧采样） | 验证结论 |
| --- | --- | --- | --- | --- |
| **macOS 桌面交互窗口**（Apple M4，`tide-view`，300 帧长测） | `forge-district` | Metal / Apple M4 / `1280×720`（151 draws, 1,090 实例） | **`34.53 FPS`**（P50 `25.33 ms`，P95 `49.54 ms`，P99 `61.64 ms`） | 连续 300 帧无崩溃、无掉窗、稳定呈现 |
| **macOS 桌面交互窗口**（Apple M4，`tide-view`，300 帧长测） | `forge-container` | Metal / Apple M4 / `1280×720`（1,002 箱, 3,100 实例） | **`21.57 FPS`**（P50 `45.86 ms`，P95 `63.20 ms`，P99 `74.67 ms`） | 连续 300 帧无崩溃；高实例化波纹箱 + 湿润地板呈现完整 |
| **iOS Simulator**（iPhone 17 Pro / iOS 26.3，宿主机 Apple M4） | `forge-container` | Metal / Apple iOS simulator GPU / `Bgra8Unorm` / `2250×1146` | **`26.86 FPS`**（P50 `36.86 ms`，P95 `43.13 ms`，P99 `62.44 ms`） | 截图目视核对通过：1,002 箱、喷漆贴花、湿润反光、HUD 触控按钮完整无伪影 |
| **Android Emulator**（Medium_Phone / API 37 / `arm64-v8a`，宿主机 Apple M4） | `forge-container` | Vulkan / Goldfish GFXStream (Apple M4) / `Rgba8Unorm` / `2400×1080` | **`8.98 FPS`**（P50 `111.66 ms`，P95 `122.05 ms`，P99 `132.05 ms`） | 截图目视核对通过：Vulkan 管线与 QuickJS 全链路运行正常（帧率受 GFXStream 跨进程 Vulkan 转发与 2400×1080 全分辨率限制） |

## 4. 显式缺口与后续边界

1. **GPU 侧直传压缩纹理（VRAM 4:1）**：**已打通**。`src/driven/capabilities.rs` 与 `src/platform/browser.rs` 自动协商 `TEXTURE_COMPRESSION_BC | TEXTURE_COMPRESSION_ASTC`；`packages/three/src/{mips.rs,lib.rs,web.rs}`、`packages/native-js/src/lib.rs`、`packages/three/scene-images.js` 与 `Forge TFORGE2` 已实现 BC7 / ASTC 4×4 压缩块直传 GPU 显存（Apple M4 Metal 实测 256×256 BC7 占 `65,536 B`、64×64 ASTC 4×4 占 `4,096 B`，精确 4:1 显存压缩；不支持 BC7 的适配器自动回退 CPU 解码）。后续可继续补齐离线 ASTC `.tfb` 烘焙档以服务移动端纯 ASTC 真机。
2. **真机帧率、热降频与功耗**：本次已完成 iOS Simulator（Metal 2250×1146）与 Android Emulator（Vulkan 2400×1080）全链路启动、120 帧采样与截图目视验收；**真实手机硬件的帧率、温升与功耗曲线**不能由模拟器替代，需后续在 iOS/Android 真机连接下用 `--device-build` 采集。

## 5. 可复跑验证命令

```sh
# 1. Rust 格式化、单测（forge + forge_mesh + forge_ktx2）与全 workspace Clippy
cargo fmt --all -- --check
cargo test --locked -p tide3d --lib forge
cargo clippy --locked -p tide3d -p tide3d-three -p tide3d-js --all-targets -- -D warnings

# 2. 重建 Wasm 与原生 release 宿主（tide-js + tide-view）
node tools/three/build.mjs
cargo build --locked --release -p tide3d-js --bin tide-js --bin tide-view

# 3. 全套 Forge（含 CSG / QEM / TFORGE2 BC7 / KTX2 / WorldPartition 流送）与回归单测（55/55）
node --test packages/engine/forge.test.mjs packages/engine/procedural.test.mjs packages/engine/prefabs.test.mjs packages/engine/hlod.test.mjs packages/engine/detail.test.mjs packages/engine/atmosphere.test.mjs packages/engine/scene-asset.test.mjs

# 4. 全仓严格 TypeScript 校验
node tools/three/sdk-usage.mjs

# 5. 离线 BC7 + KTX2 压缩烘焙 CLI
node tools/three/forge-bake.mjs target/forge-district-check/district-manifest.json target/forge-district-check/district-bc7.tfb --codec bc7 --ktx2-dir target/forge-district-check/ktx2

# 6. 桌面 Metal 离屏 + 300 帧交互窗口长测
TIDE_JS_BIN="$PWD/target/release/tide-js" TIDE_VIEW_BIN="$PWD/target/release/tide-view" TIDE_INTERACTIVE_SOAK=1 node tools/three/reference/forge-soak.mjs

# 7. iOS Simulator / Android Emulator 实测（需先启动对应模拟器）
TIDE_GAME_SAMPLE=1 node tools/three/native/game.mjs play examples/forge-container/main.ts --platform ios
TIDE_GAME_SAMPLE=1 node tools/three/native/game.mjs play examples/forge-container/main.ts --platform android
```
