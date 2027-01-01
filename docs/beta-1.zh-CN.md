# Beta-1 · 视锥剔除与跨引擎万人容量对测

**状态**　第一轮已落地并完成双端 + 模拟器实测（基线 `origin/main` `8fa64e0`）。

本轮沿着 [Alpha-3 极限压测](alpha-3.zh-CN.md) 暴露出的真实瓶颈与 [1.0 对测计划](engine-plan.zh-CN.md#10-目标与里程碑--万人港城) 推进两项工作：
1. **引擎级 `InstancedMesh` 与 `StaticCluster` HLOD 真实视锥剔除**（Rust 批量 `Visibility` + JS 回退 + `sceneGuard` 失效保护 + 离屏 `targets` 一致性）。
2. **冻结负载 A/B/C/D 跨引擎万人容量对测基线**（原版 `three.js` r188 WebGL2 vs Tide3D Rust/Wasm vs Tide3D WebGPU vs Tide3D Native Metal，`2,000 → 10,000` 活跃实体）。

---

## 一、引擎级 `InstancedMesh` / `StaticCluster` 视锥剔除

### 根因定位与失效规则
- **定位**：此前 `packages/three/visibility.js`、`scene.js`、`scene-guard.js` 对所有 `o.isInstancedMesh` 无条件跳过 CPU/Rust 视锥剔除（仅保留给绑定 GPU 可见性的实例流），导致所有 `StaticCluster.build('far')`（已在 `packages/engine/hlod.js:44` 调用 `computeBoundingSphere()`）及带显式包围球的普通 `InstancedMesh` 全部绕过剔除，`megacity-100m` 中 75 个背向格仍被完整提交（`culled = 0`）。
- **单一规则**（`canCullObject(o)` 位于 `packages/three/visibility.js`，被 `scene.js`、`targets.js` 复用）：
  - 非绑定流（`!o[instanceSource]`）、`o.frustumCulled === true`、`o.count > 0` 且已显式计算/赋值 `o.boundingSphere != null` 的 `InstancedMesh` 与 `StaticCluster` 纳入 Rust 批量 `tree.cull` / `backend.cullSpheres` 与 JS 回退剔除。
  - `o.boundingSphere === null` 时**绝不**自动调用 `computeBoundingSphere()`，也不误剔除，保持对仅改 `instanceMatrix` 未更新包围球代码的零破坏兼容。
  - **失效保护**：`Visibility` 每帧校验 `(center.xyz, radius)` 标量；`scene-guard.js` 订阅 `o.boundingSphere`、`sphere.{center,radius}` 及 `sphere.center.{x,y,z}`，原地改动或置空立即失效；离屏阴影投射体若命中 `shadowVolume` 仍被保留。
- **单元测试**：`packages/three/instanced-culling.test.mjs`（3 项专项测试 + 既有 75 项场景/HLOD/流送测试全部通过）。

### 同负载前后对照（零游戏代码改动，Apple M4，`640×400` 离屏）

| 场景与宿主 | 优化前 Draws / Tris | 优化后 Draws / Tris | CPU（P50 / P95 / Max）变化 | Queue（P50 / P95 / Max）变化 |
| --- | --- | --- | --- | --- |
| **`megacity-100m`（Metal，1.1 亿源三角）** | `106` / `373,116` | **`46`（-56.6%）** / `355,116` | `8.36 / 14.30 / 18.71` → **`7.70 / 13.61 / 21.06 ms`** | `23.51 / 32.69 / 40.99` → **`19.63 / 31.02 / 37.74 ms`**（P50 **-16.5%**） |
| **`megacity-100m`（WebGPU，1.1 亿源三角）** | `106` / `373,116` | **`46`（-56.6%）** / `355,116` | `1.30 / 2.10 / 4.10` → **`1.10 / 1.80 / 3.70 ms`** | `18.10 / 23.80 / 27.50` → **`17.20 / 25.30 / 31.50 ms`** |
| **`harbor-district`（Metal，384 建筑 + 2k 人车）** | `58` / `34,130` | **`56`** / `33,554` | `3.70 / 11.29 / 18.49` → `3.95 / 11.94 / 14.65 ms` | `9.33 / 19.94 / 36.01` → **`7.93 / 16.49 / 25.30 ms`**（Max **-29.7%**） |
| **`harbor-district`（WebGPU，384 建筑 + 2k 人车）** | `58` / `34,130` | **`56`** / `33,554` | `1.10 / 2.00 / 7.70` → `1.10 / 2.00 / 7.10 ms` | `7.40 / 19.30 / 32.10` → **`5.70 / 10.80 / 16.60 ms`**（Max **-48.3%**） |
| **`harbor-10k`（Metal，576 建筑 + 10k 人车）** | `67` / `129,278` | **`56`（-16.4%）** / `127,348` | `4.07 / 10.10 / 37.10` → **`3.59 / 4.27 / 5.31 ms`**（P95 **2.4×**） | `7.14 / 14.14 / 38.84` → `8.28 / 14.97 / 29.04 ms` |
| **`canyon-rail`（Metal & WebGPU，非港口）** | `13` / `12,976` | **`12`** / `12,832` | 双端一致，零回归 | 双端一致，零回归 |

- **负向对照记录（已回退）**：在 `megacity-100m` 上单独验证了 112 面 `LOD1` 阴影代理替身（将阴影 Pass 从 276.7k 降至 2.8k 三角形）；尽管 WebGPU Queue P50 下降 8.7%（`17.2 → 15.7 ms`），Metal Queue P50 反而回升 3%（`19.6 → 20.2 ms`）且 iOS Simulator P99 回退（`97.9 → 108.7 ms`），按工程基线已回退该阴影代理，证实 Retina `2250×1146` 下的核心 GPU 瓶颈在**主 Pass 微三角形光栅与集群级剔除**，而非阴影 Pass。

---

## 二、冻结负载 A/B/C/D 跨引擎万人容量对测

- **复跑入口**：`node tools/three/reference/beta1-abcd-capacity.mjs target/beta-1/abcd-capacity`
- **冻结负载与边界说明**（Apple M4，`640×400`，`1024×1024` 方向光阴影，576 栋建筑，20% 车辆 / 80% 行人，每帧 4 固定步 × 50 帧 = 200 步，tick 40 封主路改道，跳过前 5 帧热身采样）：
  - **A（原版 three.js r188 WebGL2 + 扁平 TypedArray JS 路网模拟）**：全 `InstancedMesh`（10 draws），无每步对象分配。
  - **B（原版 three.js r188 WebGL2 + Tide3D Rust/Wasm `NetworkFlow`）**：与 A 相同渲染器，仅替换模拟为 Rust/Wasm `advancePacked`。
  - **C（Tide3D Web · Chrome WebGPU）**：完整 `examples/harbor-10k/main.ts`（56 draws，BC7 PBR 贴图 + 两级 HLOD 流送 + HUD + 完整 WebGPU 队列等待）。
  - **D（Tide3D Native · macOS QuickJS + Metal）**：完整 `examples/harbor-10k/main.ts`（56 draws，无 WebView，Rust 原生实例直绑 + Metal 队列等待）。
  - **采样边界**：Chromium 无头 WebGL2 下 ANGLE 的 `gl.finish()` 返回异步命令提交时间，因此 A/B 的 `complete` 口径等价于 CPU + 驱动提交，不直接等同于 C/D 的全 GPU 队列排空；且 A/B 为 10 个纯色非流送 draw，C/D 为 56 个含 BC7 材质、HLOD 流送与 HUD 的完整游戏帧。

| 活跃实体档 | A · three.js + JS 模拟（CPU P50 / P95） | B · three.js + Rust/Wasm（CPU P50 / P95） | C · Tide3D WebGPU（CPU P50 / P95；Queue P50） | D · Tide3D Native Metal（CPU P50 / P95；Queue P50） |
| --- | --- | --- | --- | --- |
| **2,000** | `0.40 / 0.60 ms` | `0.40 / 0.70 ms` | `1.10 / 1.60 ms`（Queue `6.10 ms`） | `3.26 / 4.79 ms`（Queue `7.86 ms`） |
| **5,000** | `2.50 / 2.80 ms` | `0.80 / 1.00 ms`（**3.1×**） | `1.30 / 1.80 ms`（Queue `6.50 ms`） | `3.18 / 4.39 ms`（Queue `7.63 ms`） |
| **8,000** | `5.40 / 5.60 ms` | `1.20 / 1.60 ms`（**4.5×**） | `1.50 / 1.80 ms`（Queue `6.50 ms`） | `3.36 / 4.29 ms`（Queue `7.96 ms`） |
| **10,000** | **`10.00 / 10.40 ms`** | **`1.50 / 2.00 ms`（6.7×）** | **`1.70 / 2.20 ms`（5.9×）**；Queue **`7.10 ms`** | **`3.59 / 4.27 ms`（2.8×）**；Queue **`8.28 ms`** |

### 核心结论与后续方向
1. **万人模拟扩展性**：纯 JS 路网模拟（A）在 2k → 10k 间 CPU 耗时膨胀 **25×**（`0.40 → 10.00 ms`），而 Tide3D Rust `NetworkFlow`（B/C/D）在 10k 档仍仅占 **1.5–3.6 ms**（D 原生 Metal 从 2k 到 10k 仅增加 **`+0.33 ms`**，近乎平缓扩展）。
2. **真机两倍容量声明边界**：本表证明桌面 M4 离屏下的 CPU 吞吐优势（C 相对 A 为 5.9×、D 相对 A 为 2.8×）；按 [1.0 条件](engine-plan.zh-CN.md#10-目标与里程碑--万人港城)，两台物理手机真机的 20 分钟交替长测与 2× 最终容量边界仍保留待真机接入后实测判定。
