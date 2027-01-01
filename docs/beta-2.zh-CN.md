# Beta-2 · 旗舰可玩作品《最后一车灯油 · 万人港城》

基线为 `main@748df8d`（PR #12，Beta-1.1 全绿 CI 基线）。

Beta-2 的核心目标不再是新增零散引擎特性，而是将此前分散在 `last-oil`、`harbor-10k`、`lantern-harbor`、`megacity-100m`、`harbor-kit` 与 `Forge` 中的各项核心能力，整合为**同一份零平台分支 TypeScript 作品** [`examples/tide-harbor/main.ts`](../examples/tide-harbor/main.ts)，并用**无作弊、无空断言、含遮挡剔除 ID 图与反例对照**的自动化套件在 macOS Metal、Chrome WebGPU 与实时 iOS Simulator Metal 上实测通过。

> [!NOTE]
> 保留轻量级的 [`examples/last-oil/`](../examples/last-oil/main.ts) 作为快速回归基线；《最后一车灯油 · 万人港城》位于独立目录 [`examples/tide-harbor/`](../examples/tide-harbor/main.ts)。

---

## 一、单份代码整合的核心能力

| 能力维度 | 在 `examples/tide-harbor/` 中的真实落地 |
| --- | --- |
| **万人持续模拟** | 单一连通 `5×5` 港口路网（80 条有向车道、64 m 街区），**10,000 个活跃实体**（`480` 辆多零件拼接 Forge 油罐/货车 + `9,520` 名多零件拼接人形港工）以 60 Hz 固定步在 Rust `NetworkFlow` 中持续运转；通过 `vehicles.bind()` / `walkers.bind()` 零拷贝直连渲染 |
| **真实 3D `Raycaster` 点选与跨区追踪** | 任意点击或按 `P` 对 `480` 辆真实车辆的当前 3D 几何体执行 `THREE.Raycaster.intersectObject` 射线检测，读取对应车辆的持久清单（`key`、司机、货物、订单号 `ORD-xxxx`、出发地与目的地），支持 `V` 键跨街区锁定追踪 |
| **封桥绕行与全阻断反例** | 按 `Space` 关闭中央开合桥（`MAIN_BRIDGE_EDGE = 9`），触发真实拥堵与 `42` 辆车绕行北/南环线；按 `X` 封锁全部 5 座东向桥梁作为严格反例（油车无法到站、库存为 0、灯塔拒绝点亮） |
| **按需流送外部版本化 GLB 地标** | `openAssetPack()` + `streamPartition`（`cellSize: 128, near: 1, far: 1`）按区流送西区炼油厂 `west-refinery.glb` 与东区灯塔 `east-lighthouse.glb`，共享同一张外置 `harbor-granite.png` 贴图；冷启动西码头时东灯塔主机请求数为 `0`，到达东码头后西炼油厂卸载、`harbor-granite.png` 全程仅读取 `1` 次 |
| **Forge 建筑城区与黄昏港湾** | 384 栋 BC7 压缩纹理（`196,763 B` `.tfb`）Forge 建筑 + 双级 HLOD（`StaticCluster`），配合黄昏海面、东西南海堤、停泊 Forge 货轮（`Assets.freighter`）、两台门机吊车（`Assets.crane`）、暖色路灯与灯塔旋转光束 |
| **完整交付、战斗与跨进程存档** | 提前点亮灯塔严格拒绝（`ignited === 0`）；`oil-001` 绕行完成后于第 `2883` tick（48.05 s）真实到站入库（`stock === 1`）；按 `F` 击退港口袭击者；到站后按 `E` 点亮东灯塔（`ignited === 2980`）；第 `1000` tick 存档（`K`）并在全新进程恢复后产生逐字段一致的终局结果 |

---

## 二、自动化严格实测结果（macOS Metal · Chrome WebGPU · iOS Simulator）

复跑命令（macOS Metal + Chrome WebGPU 四场景全套验证）：

```sh
node tools/three/reference/beta2-flagship-harbor.mjs target/beta-2/tide-harbor
```

实时 iOS Simulator 验证命令（`2250×1146` Metal）：

```sh
TIDE_GAME_SAMPLE=1 SIM=<UDID> node tools/three/native/game.mjs play examples/tide-harbor/main.ts --platform ios
```

### 1. 玩法、流送、遮挡可见性与跨端一致性（Apple M4 · macOS Metal vs Chrome WebGPU · `640×400`）

| 验收项 | macOS Metal | Chrome WebGPU | 说明 |
| --- | --- | --- | --- |
| 活跃实体数 | `10,000`（480 车 + 9,520 人） | `10,000`（480 车 + 9,520 人） | 双端一致 |
| 封中央桥绕行车数 (`rerouted`) | `42` | `42` | 真实绕行北/南环线 |
| 真实 3D `Raycaster` 点选 | `veh-0295` (`KOWALSKI · SEA SALT · ORD-0295`) | `veh-0295` (`KOWALSKI · SEA SALT · ORD-0295`) | 非主角货车，双端一致 |
| 外部资产流送与共享贴图 | 冷启动西码头东灯塔请求 `0`；到东码头西炼油厂卸载；`harbor-granite` 读取 `1` 次 | 同左（读取 `1` 次） | `cleanupErrors = 0` |
| 到站前尝试点灯 (`tick 560`) | 拒绝（`ignited = 0`） | 拒绝（`ignited = 0`） | 严格受真实库存门控 |
| **真实绕行到站 (`arrival`)** | **`tick 2883`（48.05 s），`stock = 1`** | **`tick 2883`（48.05 s），`stock = 1`** | 真实跑完 384 m 绕行全程 |
| 灯塔点亮 (`ignited`) | `tick 2980` | `tick 2980` | 到站后点亮 |
| **全 5 桥阻断反例** | `arrival = null, stock = 0, ignited = 0` | `arrival = null, stock = 0, ignited = 0` | 严格反例通过 |
| **跨进程存档恢复 (`tick 1000` → `3040`)** | `tick/arrival/stock/ignited/selectedKey` 全部一致 | 同左 | 零状态漂移 |
| **遮挡剔除 ID 图可见实体** | **`588` raw / `331` 个（≥ 4 px：43 车 + 288 人）** | **`588` raw / `331` 个（≥ 4 px：43 车 + 288 人）** | 逐像素解码真实渲染帧，建筑为黑色遮挡体，零径向近似 |
| 中央路口交互帧（`stepsPerFrame=1`, 58 draws / 540,666 tris） | CPU P50 `4.452 ms` / P95 `5.221 ms`；Queue P50 `8.325 ms` / P95 `10.722 ms` | CPU P50 `1.100 ms` / P95 `1.800 ms`；Queue P50 `5.200 ms` / P95 `8.300 ms` | 60 Hz 实步采样（`640×400` 离屏帧） |

### 2. 实时 iOS Simulator 窗口验证（iPhone 17 Pro · `2250×1146` Metal）

| 指标 | 实测结果 | 边界说明 |
| --- | --- | --- |
| 分辨率与后端 | `2250×1146` · Metal (`Bgra8Unorm`) | Apple M4 宿主机运行 iOS Simulator，非 iPhone 物理真机 |
| 帧率与帧间隔（120 帧采样） | **60.00 FPS**，P50 `16.67 ms`，P95 `16.79 ms`，P99 `17.01 ms` | 外部 `west-refinery.glb` 与 BC7 建筑、万人交通正常渲染无诊断错误 |

### 3. SDK 契约与工程门禁

- `node tools/three/sdk-usage.mjs tide-harbor`：通过，零平台分支代码、零引擎内部路径依赖。
- `node tools/three/sdk-contract.mjs`：全部 59 个样例与 API 契约通过。

---

## 三、明确记录的验证边界与下一步（Beta-3 / Beta-4）

本轮严格遵循不夸大完成度的工程原则，明确以下边界：

1. **视觉与交互仍属 Beta-2 功能打通阶段**：当前已完成黄昏光照、海面、BC7 建筑、多零件车/人、GLB 地标与灯塔光束的完整集成，但尚未达到商业级画质标准（海面平面反射/波纹、体积雾、丰富建筑立面、动态音效与手机触控面板将在 **Beta-3** 集中打磨）。
2. **尚未覆盖真实物理手机与公平 A/B/C/D 对测**：当前移动端数据来自 iOS Simulator（宿主机为 M4），Android/iOS 双物理真机 20 分钟长测与严格同构的 $O(N)$ 优化版 Three.js 对比基准留待 **Beta-4**。
3. **本轮未声称相对 Three.js 的性能倍数**：`interactive1TickCpuMs` 仅记录《最后一车灯油 · 万人港城》自身在 macOS Metal / Chrome WebGPU 上 60 Hz 稳态运行的绝对开销。
