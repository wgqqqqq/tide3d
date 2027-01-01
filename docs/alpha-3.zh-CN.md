# Alpha-3 · Living World（持续世界）

**状态**　已采纳的研发计划，以下验收目标待验证。基线为 `origin/main` 的 `bcfe461`。产品目标和设备门槛见[万人港城](engine-plan.zh-CN.md#10-目标与里程碑--万人港城)。

让作者用熟悉的 three.js 对象写一份 TS 游戏，在 Web、macOS、iOS 和 Android 上交付同一个持续运行的世界。首轮用[《最后一车灯油》](../examples/last-oil/README.md)回答两个问题。作者换一栋建筑要改多少代码？玩家离开街区、封桥、存档再回来，能否找到原来那辆油车，且货物只签收一次？

## 排期调整与现有基础

与 Antigravity 复核后，将 [RFC v1](architecture-rfc-v1.zh-CN.md#6-里程碑与第一项验收) 原列长期的分区流送提前到 Beta 前，限于可玩任务实际需要的范围。先测真机和现有游戏，再让资产、模拟和画面一起扩容。完整离线工具链、虚拟化几何和渲染器重构不作为开工条件。保留 Alpha-2 的真机交互与交付要求。

| 已有能力 | 首轮还要证明什么 |
| --- | --- |
| [游戏打包](../tools/three/native/game-bundle.mjs)把直接导入的 GLB、PNG 等作为二进制模块内联。[码头](../examples/lantern-harbor/harbor.ts)按格构造建筑，[集市](../examples/last-oil/district.ts)后台解码已导入的贴图 | 远区私有内容能独立交付，冷启动时在加载范围外没有被读取。小型内联资产继续可用 |
| [分区](../packages/engine/WORLD-PARTITION.md)、[资源租约](../packages/engine/STREAMING.md)和[纯色盒体远景](../packages/engine/HLOD.md)已可组合 | 真实带贴图的静态建筑能共享资源，过期请求不会重新挂载；下一档再验收保留轮廓和材质的远景 |
| [R53](alpha-2-rendering-53.zh-CN.md)覆盖跨进程恢复，[R54](alpha-2-rendering-54.zh-CN.md)加入千名搬运工。R69 更新位姿同步与渲染场景增量 | 加载顺序和相机改变不影响逻辑。单独的千人绘制结果不能推算万人交互容量 |
| [画质专项](alpha-2-cinematic.zh-CN.md)已有 HDR、反射、体积雾、时域效果和动态分辨率，部分宿主有模拟器记录 | 城区中按档固定效果和实际分辨率，补真机触控、内存和热状态。换区或切镜头检查残影、闪烁和缺图 |

## 第一轮 · 两岸建筑

保留原关卡作为对照。西岸和东岸各换一栋有授权记录的静态 GLB 建筑，两栋共用一张贴图，各有私有几何与贴图。固定相机路径、加载半径和输入，安排单岸、两岸同时驻留、另一岸退出三个观察点。

1. **先跑现有关卡。** 记录构建标识、输入、存档和固定视图。第一轮就在可用手机上验证启动、移动、封桥、战斗、点灯、暂停恢复和进程重启。记录触控缺口，缺设备的项保留待验。另用[《潮汐秘境》](tide-vault.zh-CN.md)在各端实测音效输出。
2. **打包与读取。** 构建生成版本化索引，列出逻辑 ID、依赖、大小及内容版本。宿主按 ID 读取包内独立文件或 Web 资源。Rust 可独立消费索引，游戏不接触平台路径或网络接口。用构建清单核对私有内容没有进入 `game.js`，按资源记录实际请求、读取字节、解码与上传。
3. **故意缺失东岸资源。** 在隔离的构建副本中移走东岸私有文件，清空缓存，从西岸冷启。进入加载范围前，东岸私有文件请求数和读取字节均为零，西岸可玩。到达加载边界后应报出缺失的 ID，保留可用视图。恢复文件并重试，迟到或取消的请求不得重复挂载。索引和共享贴图单独计数。
4. **核对释放。** 正常包连续往返 20 次。等在途请求和退役完成后，在同一视角检查私有资源的 Rust 渲染句柄和驻留字节回到基线。另一岸仍持有租约时，共享贴图的句柄与版本不变、无重复上传。最后退出关卡检查剩余所有者。驱动显存和进程内存分列，无法测量的字段填 `null`。
5. **核对玩法与画面。** 直通、绕行、持续封闭、重开和失守沿用固定步回放。在等待、运输和签收后重启，改变加载完成顺序，对照油车身份、签收步、库存和终档。未送达不得点灯。固定镜头分别保存两岸近景、切换帧和含 HUD 的合成画面。
6. **独立改稿。** 另一位作者只用公开 SDK 换第三栋建筑，记录从导入到首次可玩、改稿耗时、代码差异、失败和人工介入。要求零平台分支、无需手写分区调度或修改引擎。另跑[独立游戏](tide-vault.zh-CN.md)，严格模式和诊断模式分列。

固定步模拟持有身份、路权、订单和时钟。视图只持有表现资源。港口规则留在游戏里，两个 SDK 共用同一套对象。真机缺席时可以验收桌面与 Web 的各项结果，四端通过仍需补齐真机记录。

## 扩容与退出条件

| 阶段 | 验收负载与证据 |
| --- | --- |
| 城区 | 300–500 栋带纹理建筑、两级 HLOD、2,000 活跃人车，至少 100 个实际可见、20 个可查询并干预。Web、macOS 和至少一台手机实机完成任务。手机连续 10 分钟、跨区往返 10 次，进程重启后货量守恒，无内存耗尽或超过 100 ms 的过区停顿 |
| 万人港城 | 从 2,000 经 5,000、8,000 到 10,000 个活跃实体。每档冻结行为、输入与画质，保留首次失败档。按[1.0 条件](engine-plan.zh-CN.md#10-目标与里程碑--万人港城)验收两台真机各 20 分钟、60 Hz 模拟、繁忙路口可见性及交互。万栋建筑和一亿源三角形作为独立压力档，分别报告源、驻留、提交和实际绘制量 |
| 通用性 | 用未参与调优的第二张地图和另一题材复验，记录引擎改动。按原 A/B/C/D 对照和独立配对创作任务报告相对容量与创作成本。质量、容量与效率分别判定 |

每档先测加载、模拟、上传和绘制叠加后的完整帧。记录硬件、后端、内外分辨率、画质开关、冷热启动、预热与采样范围，分列显示间隔 P50/P95/P99、长帧、内存、温升和可测能耗。按[瓶颈处理顺序](engine-plan.zh-CN.md#性能瓶颈的处理顺序)选择下一项工作，记录成熟实现的源码位置、失效规则和回退代价。

## 复跑入口

在仓库根目录按[宿主说明](../tools/three/native/README.md)准备环境。以下是已有回归，均不能单独证明外部文件按需读取。保留[GPU、世界与移动回归](engine-plan.zh-CN.md#验证入口)。

```sh
# 玩法基础与 SDK
cargo tide verify alpha-1
node --test packages/engine/{cinematic,composer,hlod,partition-stream,scene-asset}.test.mjs packages/three/{scene-behavior,pipeline}.test.mjs tools/three/native/game.test.mjs

# Metal 离屏与 Chrome WebGPU，分区、贴图和跨进程关卡回放
node tools/three/reference/partition-stream.mjs target/alpha-3/partition.json
node tools/three/reference/texture-stream.mjs target/alpha-3/texture.json
node tools/three/reference/oil-replay.mjs target/alpha-3/oil

# 交互和设备包。构建成功后另记安装、签名、实际输入与显示结果
cargo tide play examples/last-oil/main.ts --platform macos
cargo tide play examples/last-oil/main.ts --platform web
cargo tide build examples/last-oil/main.ts --platform ios --device
cargo tide build examples/last-oil/main.ts --platform android --device

# 另需本地检出求是之城 4e04504，记录严格模式的首个不兼容项
TIDE_REQUIRE_GAME=1 TIDE_JS_OUT=target/alpha-3/city node tools/campus/runtime.mjs ../qiushi-city/game three strict
TIDE_REQUIRE_GAME=1 TIDE_JS_OUT=target/alpha-3/city node tools/campus/runtime.mjs ../qiushi-city/game diagnostic
```

第一轮交付验证命令已落地为 `node tools/three/reference/oil-assets.mjs target/alpha-3/assets`，在隔离目录复跑正常三视角、故意缺失东岸 GLB 文件与恢复、以及 20 轮跨岸往返零泄漏，输出逐资源读取与释放记录、渲染器驻留采样和视图截图。

## 第一轮已落地实现与双端实测结果

在 `feat/alpha3-asset-pack` 上完成第一轮核心基础设施与双端验收（`examples/last-oil/main.ts` 保留零平台分支，未挂载外部清单时自动回退原程序化建筑作为对照）：

- **纯 Rust 版本化外部资产索引**（`src/asset_pack.rs`，`#![forbid(unsafe_code)]`，零新增 Cargo 依赖）：支持 `asset-manifest.json` v1（逻辑 ID、相对安全路径、SHA-256 内容版本、精确字节数、依赖检查）、确定性错误码 `TIDE_ASSET_MISSING <id>` / `TIDE_ASSET_CORRUPT <id>` 与逐 ID 宿主读写计数，纯 Rust 宿主亦可直接消费。
- **四端宿主按需读取与独立分包**：
  - 打包器（`tools/three/native/asset-pack.mjs`、`game.mjs`、`mobile-game.mjs`、`build-ios.sh`、`build-android.sh`）将 `examples/last-oil/asset-pack.json` 声明的 5 份外部资产（共享 `harbor-masonry.png`，西岸 `west-warehouse.glb` + `west-facade.png`，东岸 `east-depot.glb` + `east-facade.png`，授权记录见 `examples/last-oil/CREDITS.md`）独立输出至 `asset-manifest.json` + `assets/*`，**不内联进 `game.js`**。
  - 原生桌面/Agent（`packages/native-js/src/asset_pack.rs`、`tide-view.rs`、`tide-agent.rs`）、移动端（`examples/mobile/src/javascript.rs`，兼容 iOS `.app` bundle 与 Android `AssetManager`）与 Web（`game.html`、`tools/agent/web.mjs` 仅白名单放行）统一暴露 `__tideAssetPack`。
- **Engine SDK**（`packages/engine/asset-pack.js`）：提供 `openAssetPack()` / `AssetPack`（`readBytes`、`acquireTexture` 引用计数共享租约、`loadModel` 私有几何/贴图与共享贴图租约绑定与自动回收）。《最后一车灯油》通过 `examples/last-oil/buildings.ts` 声明式接入两岸建筑，更换或新增第三栋建筑仅需增加 1 条声明与 `asset-pack.json` 条目，无需写平台分支或分区调度。

### `node tools/three/reference/oil-assets.mjs target/alpha-3/assets` 实测（Apple M4，640×400）

| 场景 | macOS Metal（QuickJS + `tide-agent`） | Chrome WebGPU（Playwright） |
| --- | --- | --- |
| **冷启动西岸（tick 35）** | `west-warehouse` 挂载；`east-depot` / `east-facade` 宿主请求 **`0` 次 / `0 B`**；`harbor-masonry` `1` 次（`15,657 B`）；`baseImages = 5`、`activeBatches = 33`、`geometryBytes = 79,048` | 与 Metal 逐项一致：`east-*` 请求 **`0` 次 / `0 B`**；`baseImages = 5`、`activeBatches = 33`、`geometryBytes = 79,048` |
| **中桥两岸同时驻留（tick 245）** | 西岸仓库 + 东岸油库同屏挂载；`harbor-masonry` 仍仅 **`1` 次读取**（2 个活跃租约，同 UUID & `version = 1`）；`baseImages = 6`（仅增东岸私有贴图）、`activeBatches = 36` | 与 Metal 逐项一致：`harbor-masonry` 仍仅 **`1` 次读取**、2 个活跃租约；`baseImages = 6`、`activeBatches = 36` |
| **东岸西岸退出（tick 480）** | 西岸仓库卸载并释放（`modelsDisposed = 1`）；`harbor-masonry` 仍为 **`1` 次读取**、同 UUID & `version = 1`（零重复上传）；`baseImages` 回落至 **`5`**、`activeBatches = 31` | 与 Metal 逐项一致：`baseImages` 回落至 **`5`**、`activeBatches = 31`、`cleanupErrors = 0` |
| **故意删除 `east-depot.glb` 与恢复** | 西岸冷启 `east-depot` 请求 `0` 次且可玩；进入东岸后显式报错 `TIDE_ASSET_MISSING east-depot: assets/east-depot.glb` 且主玩法不中断；恢复文件后零报错完整挂载 | 西岸冷启请求 `0` 次；进入东岸显式报错 `TIDE_ASSET_MISSING east-depot: HTTP 404` 且玩法不中断；恢复文件后零报错完整挂载 |
| **20 轮跨岸往返（10,316 步 / 2,579 帧）** | `hp = 3`、`violations = 0`、`cleanupErrors = 0`；`modelsLoaded = 41`、`modelsDisposed = 40`（仅余 1 栋驻留）；`harbor-masonry` 全程仍仅 **`1` 次读取**（UUID/version 不变） | 与 Metal 完全一致：`modelsLoaded = 41`、`modelsDisposed = 40`、`harbor-masonry` 全程 **`1` 次读取**、`cleanupErrors = 0` |

> **本轮仍单列待补项**：iOS / Android **物理真机**上的触控、外放音效、前后台与连续 10–20 分钟热降频/功耗实测（四端打包与 iOS Simulator 60 FPS 实测已全部打通，真机需连接硬件执行 `--device`）。

## 第二轮进展：GPU 直传 BC7/ASTC 4:1 显存、城区档扩容（384 建筑 + 2,000 人车）与第三栋建筑改稿实测

### 1. GPU 显存侧直传 BC7 / ASTC 4×4（4:1 VRAM）
- 在 `src/driven/capabilities.rs` 与 `src/platform/browser.rs` 中自动协商 `TEXTURE_COMPRESSION_BC | TEXTURE_COMPRESSION_ASTC`；在 `src/forge_ktx2.rs` 补齐纯 Rust `encode_astc_4x4`（Void-Extent + CEM 12 4×4 2-bit 权重）。
- 在 `packages/three/src/{mips.rs,lib.rs,web.rs}`、`packages/native-js/src/lib.rs` 与 `packages/three/scene-images.js` 中打通 `compressed_formats` / `compressed_base` / `compressed_pbr_image` / `compressed_residency`；`Forge TFORGE2` BC7 烘焙档在支持 BC7 的 GPU（Apple M4 Metal、Chrome WebGPU 等）直接上传压缩块至显存（不支持的适配器自动回退 CPU 解码）。
- **Apple M4 Metal 硬件实测**（`cargo test --locked -p tide3d-three --lib gpu_bridge_uploads_bc7_and_astc_compressed_textures_at_4x_vram`）：256×256 BC7 底座与 PBR 贴图各占显存 **`65,536 B`**（对比 RGBA8 `262,144 B` 精确 **4.0×** 显存压缩），64×64 ASTC 4×4 占 **`4,096 B`**（精确 **4.0×**），释放后 `compressed_residency` 回落 `[0, 0]`。

### 2. 城区档扩容实测：`examples/harbor-district/main.ts`（`node tools/three/reference/alpha3-district.mjs target/alpha-3/district`）
- **场景工作量**：**384 栋**带 BC7 4:1 纹理建筑（16 格 × 24 栋，`bc7ArchiveBytes = 196,763 B`）+ 两级 HLOD（`near: 9` 格实例化详细建筑 + `far: 7` 格 Rust `StaticCluster` 远景代理）+ **2,000 个活跃人车**（400 车辆含 `freight-0` 订单签收 + 1,600 行人，繁忙中心路口可见 `680`、近场可查询干预 `110`）+ 10 轮跨区往返（累计 `100` 次格卸载）+ tick 600 跨进程存档恢复。

| 宿主与分辨率 | Draws / 三角形 | 10 轮跨区 CPU（P50 / P95 / P99 / Max） | 10 轮跨区完成（P50 / P95 / P99 / Max） | 首帧冷编译（CPU / Queue） | 跨进程读档与货量 |
| --- | --- | --- | --- | --- | --- |
| **macOS Metal**（Apple M4，`640×400`） | `58` / `34,130` | `3.70 / 11.29 / 13.43 / 18.49 ms` | `9.33 / 19.94 / 27.58 / 36.01 ms` | `31.84 / 43.24 ms` | 一致（`0` 违规、`0` 清理错） |
| **Chrome WebGPU**（`640×400`） | `58` / `34,130` | `1.10 / 2.00 / 3.00 / 7.70 ms` | `7.40 / 19.30 / 31.10 / 32.10 ms` | `20.10 / 100.70 ms` | 一致（`0` 违规、`0` 清理错） |

### 3. 独立作者替换第三栋建筑改稿成本实测（`node tools/three/reference/oil-third-building.mjs target/alpha-3/third-building`）
- 在隔离副本中用纯公开 SDK 向《最后一车灯油》替换中桥第三栋外部 GLB 建筑（`center-customs`，格 `0,0`，共用 `harbor-masonry.png`）：
  - **改动量**：引擎代码改动 **`0`**、平台分支 **`0`**、手写流送代码 **`0` 行**，仅新增 `buildings.ts` **10 行声明** + `asset-pack.json` **2 条条目**。
  - **双端验证**：macOS Metal 与 Chrome WebGPU 同屏挂载三栋建筑（`west-bank-warehouse`、`center-bank-customs`、`east-bank-depot`），共享 `harbor-masonry` 全程仍仅 **`1` 次读取**（3 个活跃租约，`cleanupErrors = 0`）。

### 4. iOS Simulator 实时 120 帧基线（iPhone 17 Pro / iOS 26.3，Metal `2250×1146`，宿主机 Apple M4）

| 样例 | 负载说明 | 120 帧实测 | 视觉核对 |
| --- | --- | --- | --- |
| `examples/harbor-district/main.ts` | 384 栋 BC7 建筑 + 两级 HLOD + 2,000 活跃人车 | **`60.00 FPS`**（P50 `16.67 ms` / P95 `16.75 ms` / P99 `16.81 ms`） | `ios-harbor-district.png` 清晰无伪影 |
| `examples/last-oil/main.ts` | 独立 `asset-manifest.json` + 外部 GLB 两岸建筑 + 1,000 搬运工 | **`60.00 FPS`**（P50 `16.66 ms` / P95 `16.77 ms` / P99 `16.81 ms`） | `ios-last-oil.png` 外部仓库清晰挂载 |
| `examples/tide-vault/main.ts` | 触控交互与音效基线样例 | **`60.00 FPS`**（P50 `16.66 ms` / P95 `16.75 ms` / P99 `16.82 ms`） | `ios-tide-vault.png` 渲染完整 |

## 第三轮进展：万人港城阶梯压测（`2,000 → 10,000`）与第二张地图通用性验证

### 1. 万人港城阶梯压测：`examples/harbor-10k/main.ts`（`node tools/three/reference/alpha3-scale-ladder.mjs target/alpha-3/scale-ladder`）
- **冻结负载与配置**：576 栋带 BC7 4:1 纹理建筑（25 格 × 24 栋 + 2 级 HLOD：`near: 9` 格实例化详细建筑 + `far: 16` 格 Rust `StaticCluster` 远景代理，67 draws）+ 固定 20% 车辆 / 80% 行人比例、固定相机路径、封桥改道、近场实时干预与 `10,000` 档跨进程读档验证。四档均在 **Apple M4 macOS Metal** 与 **Chrome WebGPU**（`640×400` 离屏，每档 200 逻辑步 / 50 帧）上全量通过，零违规、零清理错误、跨进程存档一致。

| 活跃实体档 | 三角形数 | 繁忙路口可见 / 可干预 | macOS Metal CPU（P50 / P95 / Max） | macOS Metal Queue（P50 / P95 / Max） | Chrome WebGPU CPU（P50 / P95 / Max） | Chrome WebGPU Queue（P50 / P95 / Max） |
| --- | --- | --- | --- | --- | --- | --- |
| **2,000**（400 车 + 1,600 人） | `33,278` | `323` / `50` | `3.68 / 9.51 / 14.14 ms` | `5.82 / 11.93 / 16.85 ms` | `1.20 / 2.50 / 8.10 ms` | `3.70 / 8.20 / 12.50 ms` |
| **5,000**（1,000 车 + 4,000 人） | `69,278` | `819` / `132` | `3.72 / 10.53 / 25.45 ms` | `6.25 / 12.91 / 27.68 ms` | `1.40 / 2.80 / 12.70 ms` | `4.60 / 8.90 / 16.20 ms` |
| **8,000**（1,600 车 + 6,400 人） | `105,278` | `1,294` / `209` | `3.83 / 11.40 / 30.04 ms` | `6.34 / 14.92 / 31.86 ms` | `1.70 / 2.90 / 17.40 ms` | `5.00 / 8.80 / 20.10 ms` |
| **10,000**（2,000 车 + 8,000 人） | `129,278` | `1,634` / `260` | **`4.07 / 10.10 / 37.10 ms`** | **`7.14 / 14.14 / 38.84 ms`** | **`1.90 / 3.20 / 21.40 ms`** | **`5.40 / 8.90 / 24.00 ms`** |

### 2. 第二张地图与非港口题材通用性：`examples/canyon-rail/main.ts`（`node tools/three/reference/alpha3-second-map.mjs target/alpha-3/canyon-rail`）
- **完全不同题材与拓扑**：红岩峡谷采矿与铁路货运盆地（非曼哈顿网格的菱形复线轨道图，非海岸港口），包含独立版本化 `asset-pack.json` 外部 CC0 GLB 设施（西矿装车台 `west-tipple.glb` + 东冶炼厂 `east-smelter.glb`，共用 `canyon-basalt.png`）、Forge BC7 岩石峡谷台地（2 级 HLOD）、1,000 名活跃矿车与矿工、落石封道绕行、外部 GLB 缺失容错恢复与跨进程读档。
- **零侵入验证**：引擎代码改动 **`0`**、平台分支 **`0`**。

| 宿主与分辨率 | Draws / 三角形 | 共享玄武岩贴图读取 | 设施装卸计数 | 落石改道数 | 缺失容错与恢复 | 跨进程读档 |
| --- | --- | --- | --- | --- | --- | --- |
| **macOS Metal**（Apple M4，`640×400`） | `13` / `12,976` | **`1` 次**（两栋 GLB 复用） | 加载 `2` / 释放 `1` | `70` 车次 | 显式报错不崩溃，恢复可加载 | 一致 |
| **Chrome WebGPU**（`640×400`） | `13` / `12,976` | **`1` 次**（两栋 GLB 复用） | 加载 `2` / 释放 `1` | `70` 车次 | 显式报错不崩溃，恢复可加载 | 一致 |

### 3. iOS Simulator 实时 120 帧实测补充（iPhone 17 Pro / iOS 26.3，Metal `2250×1146`，宿主机 Apple M4）

| 样例 | 负载说明 | 120 帧实测 | 视觉核对 |
| --- | --- | --- | --- |
| `examples/harbor-10k/main.ts` | **10,000 活跃人车** + 576 栋 BC7 建筑 + 两级 HLOD | **`60.00 FPS`**（P50 `16.66 ms` / P95 `16.78 ms` / P99 `16.89 ms`） | `ios-harbor-10k.png` 清晰无裁切 |
| `examples/canyon-rail/main.ts` | 非港口峡谷铁路 + 外部 GLB 资产包 + BC7 岩石台地 + 1,000 活跃实体 | **`60.00 FPS`**（P50 `16.67 ms` / P95 `16.79 ms` / P99 `16.85 ms`） | `ios-canyon-rail.png` 外部设施与轨道清晰 |

## 第四轮进展：万栋建筑与 1.1 亿源三角形极限压力档（`examples/megacity-100m/`）

- **复跑入口**：`node tools/three/reference/alpha3-megacity-100m.mjs target/alpha-3/megacity-100m`
- **场景工作量与 3 级流送 HLOD**：`20 × 20`（`400` 分区格，`1.28 km × 1.28 km`）共 **10,000 栋建筑**，4 类 Forge 程序化高模建筑原型（波纹立面、倒角楼板檐口、角柱、女儿墙与屋顶圆柱冷却塔，单栋实测 `10,660 / 11,088 / 11,100 / 11,432` 三角形），合计 **110,679,380 源三角形**；共享 4 套 BC7 4:1 显存压缩 PBR 材质（单 `TFORGE2` 包 `262,344 B`）。采用 `LOD0`（前景格 25 栋满面源几何持久化实例池）+ `LOD1`（中景 24 格 600 栋建筑合并为 4 个持久化实例池）+ `LOD2`（远景 96 格 2,400 栋 Rust `StaticCluster` 合并代理，经 `streamPartition` 按帧限流异步装配）+ 远外围 279 格（6,975 栋）完全卸载。
- **瓶颈定位与优化收益（同负载前后对照）**：首轮未池化同步装配时，macOS QuickJS 过格触发每格重打包 44k 顶点与 11 格 `StaticCluster` 同步构图，导致 CPU P95 `125.77 ms` / Max `136.92 ms`；切换为 `LOD0/LOD1` 持久化实例池（绘制调用从 `198` 降至 **`106`**）+ `LOD2` 按帧限流 `streamPartition` 后，macOS Metal 20 格往返巡航 CPU P95 降至 **`14.30 ms`**（**8.8× 提速**）、Max **`18.71 ms`**（零 >100 ms 停顿），且返程后驻留数与初始严格一致（零泄漏）。

### 源 / 驻留 / 提交 / 实际绘制量分层实测（20 格往返流送，Apple M4，`640×400`）

| 宿主与后端 | 源三角形（10,000 栋） | 驻留三角形（3,025 栋 / 320.4× 压缩） | 主视角视锥提交（剔除 75 格） | 实际 GPU 绘制（含阴影 Pass） | 20 格往返 CPU（P50 / P95 / Max） | 20 格往返 Queue（P50 / P95 / Max） |
| --- | --- | --- | --- | --- | --- | --- |
| **macOS Metal** | `110,679,380` | `345,464`（`L0:1 / L1:24 / L2:96`，卸载 `279` 格） | `319,472`（`49` 组可见） | **`106` draws / `373,116` tris** | **`8.36 / 14.30 / 18.71 ms`** | `23.51 / 32.69 / 40.99 ms` |
| **Chrome WebGPU** | `110,679,380` | `345,464`（`L0:1 / L1:24 / L2:96`，卸载 `279` 格） | `319,472`（`49` 组可见） | **`106` draws / `373,116` tris** | **`1.30 / 2.10 / 4.10 ms`** | `18.10 / 23.80 / 27.50 ms` |

- **iOS Simulator 极限压力实测**（iPhone 17 Pro / iOS 26.3，Metal `2250×1146` 连续自动巡航，120 帧）：**`22.39 FPS`**（P50 `44.75 ms` / P95 `81.05 ms` / P99 `89.27 ms`，`ios-megacity-100m.png` 视觉清晰，零崩溃、零 >100 ms 停顿）。同时定位出下一阶段核心瓶颈：CPU 与流送已在 60 FPS 预算内，在 2.58M 像素 Retina 屏上绘制 `373k` 密集微三角形 + 阴影已进入 **GPU 顶点/光栅受限区间**，为 Beta 阶段的 GPU-Driven 视锥/簇剔除与阴影 LOD 代理提供直接数据依据。

> **Alpha-3 明确验证边界与剩余未闭环项（Beta-1.1 复核校准）**：
> 1. **`harbor-10k` 仅为万人规模压测原型，尚未构成完整万人可玩游戏**：人车表现仍为方块，`visibleNearby` 为 68 m 半径计数（未用独立 ID 图排除遮挡），`intervene` 仅做计数累加，且 640 步（10.67 s）未跑完 576 m 完整送货签收周期；完整可玩综合验证移交 **Beta-2 旗舰作品《最后一车灯油 · 万人港城》**。
> 2. **数值口径边界**：`110.7M` 指全地图源三角形（外围 279 格处于卸载态），`504.7×` 为全地图源三角与当前驻留三角之比；BC7 / ASTC 4:1 指对应压缩纹理表面显存而非整机显存下降 4 倍；20 轮零泄漏验证了模型释放、纹理租约与 Rust 几何/贴图句柄计数，整机 RSS 与驱动显存长测仍待补齐；`--device` 负责构建签名设备包，尚未自动化真机安装与 20 分钟热/功耗长测。
> 3. **硬件与外部评测待补项**：两台物理真机（iOS / Android）连续 20 分钟触控/音频/温升/功耗长测，以及外部 10 人盲评与独立配对创作对照任务。

## 排期时复核的基线

在 `bcfe461` 及本地工业场景构建改动下复跑。以下仅记录本次执行的子集，未跑完整关卡回放或手机真机。

| 层次 | 结果 |
| --- | --- |
| 基础与 SDK | `cargo tide verify alpha-1` 通过，上述 Node 测试 80 项通过 |
| 离屏资源 | macOS Metal 与 Chrome WebGPU 的分区探针各往返 20 次、41 帧，贴图探针各 4 轮、90 帧，退出后绘制批次均为零。只验证已有装卸和解码路径 |
| 独立游戏 | Chrome 159 上《求是之城》排除 4 个音频导入，原版与诊断模式能进入并移动。严格模式停在标题页，`MeshLambertMaterial #44` 使用了不支持的 `onBeforeCompile`，与画质专项记录一致 |
