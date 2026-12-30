# R50 · 普通游戏整帧与到站交付

[1.0 路线](engine-plan.zh-CN.md)以万人港城为长期目标。本轮完成一段能操作的港口场景和两个较小的通用改动。第一个减少普通游戏每帧重复的材质检查。第二个让库存结算依据固定步的实际位置。两者可以独立使用。现有《风灯群岛》和自动化仓库的业务源码改动均为 0 行。

## 风灯港的两条路线

| 第 445 步 · 主桥封闭，货车绕行 | 第 1,800 步 · 灯油已入库，灯塔亮起 |
| --- | --- |
| ![WebGPU 绕行](rendering-50/web-445.png) | ![Metal 点灯](rendering-50/macos-1800.png) |
| [同一步的 Metal 图](rendering-50/macos-445.png) | [同一步的 WebGPU 图](rendering-50/web-1800.png) |

[风灯港](../examples/lantern-harbor/README.md)用 3 辆车、1 笔货和 1 座可封闭的桥验证因果关系。玩家能走动、停下、转身、用射线选车、切换跟踪对象和开关主桥。角色复用《风灯群岛》，海面高光随太阳方向近似计算。灯油、桥梁、灯塔、场景和奖励规则全部留在样例中。

[同包对照](rendering-50/routes.json)仅移除开关桥输入。直通在第 466 步签收，封桥绕行在第 816 步签收，延迟 350 步，约 5.83 秒。第 815 步油车已有返程目标，但仍在半径 1.3 的交接区外。此时库存为零。下一步才入库，到第 1,800 步仍只有一次签收。直通组在 QuickJS 只跑逻辑，Web 只绘制末帧。绕行组两端完整绘制 1,800 帧。两个渲染宿主与纯逻辑的 [20 个检查点](rendering-50/checkpoints.json)一致。车辆行依次是槽号、起点、下一节点、目标、X 和 Z，坐标按百分之一单位记录。

### 点灯时的单帧停顿

第 816 步 Web 整帧 331.4 ms，CPU 到提交为 1.6 ms，等待队列完成为 329.8 ms。Metal 整帧 22.48 ms。第 815、817 步 Web 分别为 4.6 和 4.7 ms。这一帧灯罩材质改变，加法混合精灵第一次可见，绘制从 42 增至 44 次。等待耗时包含驱动、调度和 GPU 工作，缺少硬件时间戳，无法仅据此确定是管线编译还是其他等待。

[额外复核](rendering-50/arrival.json)用[原包按步重绘](../tools/three/reference/harbor-arrival.mjs)，直达与绕行各启动一次无头浏览器，省去中途逻辑检查点，保留每次绘制，直到签收后 4 步。直达第 466 步为 11.2 ms，绕行第 816 步为 12.7 ms，两次都高于各自前后两步，但均未重现 331.4 ms 长帧。首帧也分别降到 80.4 和 75.3 ms。未重置系统和驱动缓存，因此无法把初跑异常归因于特定调用，也不能认定问题已解决。下一步应在独立场景分开测首次切换材质、首次显示精灵及已预热的重复显示。

### 谁有权改变库存

[Delivery](../packages/engine/DELIVERY.md) 在创建清单时预扣库存。每步只接受订单指定的承运者。第一次在交接区内采样到权威位置时，签收与入库同步完成。移动系统提供位置，渲染器、相机、导航计数和预估时间都不能改变库存。调用者持有持续身份与运行期实体的映射。

```ts
import { Delivery } from '@tide3d/engine/kits';

const loads = new Delivery(plan);
game.onTick(({ tick }) => {
  flow.step();
  if (loads.observe(tick, orderId, carrierId, flow.agents[slot])) {
    showReceipt(loads.arrival(orderId));
  }
});
```

上例的 `flow` 返回全体模拟位置，`slot` 由应用解析。纯 Rust 可直接使用 [Delivery::observe_network](../crates/tide3d-world/src/delivery.rs) 查询一个实体。[四节点封路与分拣仓测试](delivery.zh-CN.md)分别验证实际路网和独立的 ECS 运动。四节点实验中，计时货单第 231 步到期，车辆当时仍在等待。第 663 步获路权，第 667 步实际入库。第 963 步返程未再次入库。分拣仓覆盖错误地点、槽位复用、倒序恢复和损坏存档。

**范围**。每份清单只处理一种货物，每位承运者一笔订单。当前检查离散位置，需保证车辆至少有一步落在交接区内。恢复账本时按稳定 ID 校验清单和签收凭据。只恢复账本不能恢复车队、路权或模拟时钟。R51 做持久身份和百实体追踪，R52 再验证分区卸载、跨区连续运动与同时封多条路，R53 验证整个世界重进。

## 普通游戏原生性能

[Game](../packages/engine/game.js) 对单材质网格直接检查，去掉临时数组并复用属性列表。每帧仍检查隐藏对象和不递增版本号的直接赋值，保留严格诊断和首见 ID 顺序。[场景同步](../packages/three/scene.js)在一次绘制内按材质对象复用内置材质验证和表面判断。[共享条件](../packages/three/scene-materials.js)排除自定义钩子、Shader、节点材质、物理材质及有独立计数的贴图路径。换相机、下一帧或下一次绘制都重新判断。没有要求作者标记静态物体。

[交替测试](../tools/three/reference/material-pairs.mjs)使用当前驱动和同一个 Rust 宿主。A 仅从 `a164a2e` 读取上面三个模块，B 使用本轮实现。每条路线依次跑 A、B、B、A，之后为 B 单跑一次分段计时。测试要求每次初末快照、事件、关卡检查点、逐帧绘制数与三角形数一致，末帧 PNG 的 SHA-256 完全相同。每列先算单次运行的统计值，再取同版本两次的算术平均，单位 ms。诊断轮不计入。

| 同宿主 A → B | CPU 中位 | 场景整理中位 | 整帧中位 | 整帧 P95 | 完成 FPS |
| --- | ---: | ---: | ---: | ---: | ---: |
| [巡港 · Metal](rendering-50/guard-macos.json) | 10.38 → 9.15 | 3.45 → 2.75 | 14.20 → 13.47 | 21.07 → 18.73 | 57.83 → 58.62 |
| [移动主线 · Metal](rendering-50/main-macos.json) | 10.47 → 9.22 | 3.46 → 2.77 | 14.11 → 13.05 | 24.34 → 16.64 | 55.69 → 59.51 |
| [仓库 · Metal](rendering-50/warehouse-macos.json) | 3.37 → 3.31 | 1.19 → 1.12 | 7.54 → 7.80 | 11.14 → 12.68 | 59.95 → 58.80 |
| [巡港 · WebGPU](rendering-50/guard-web.json) | 2.05 → 2.10 | 0.65 → 0.60 | 6.35 → 6.35 | 10.05 → 9.15 | 59.74 → 59.70 |
| [移动主线 · WebGPU](rendering-50/main-web.json) | 2.00 → 2.00 | 0.60 → 0.60 | 6.50 → 6.45 | 9.30 → 9.30 | 59.87 → 59.87 |
| [仓库 · WebGPU](rendering-50/warehouse-web.json) | 0.98 → 1.00 | 0.20 → 0.20 | 7.45 → 7.45 | 12.10 → 11.80 | 51.37 → 59.32 |

在 Metal 巡港和移动主线上，CPU 中位数分别下降 11.8% 和 11.9%，整帧中位数分别下降 5.2% 和 7.5%。两次移动主线 A 的 P95 分别为 18.76 和 29.91 ms，波动很大。每个版本只有两次计时，无法推断稳定的尾延迟改善。仓库 Metal 的 CPU 略降，整帧中位数反升 3.4%，两对变化方向相反。没有跨游戏普遍提速的证据。

巡港分段测量每帧访问的节点中位数为 1,172，材质预检 0.92 ms，HUD 与 UI 0.15 ms，场景分类 1.85 ms。分类已经计入场景整理，不能再相加。仓库只有 59 个节点。各项耗时按同一轮分别取中位数，诊断轮和对照轮不可拼接。R51 的首要工作是让普通场景跳过稳定对象的重复提取，同时保留材质直接赋值、透明重排、相机移动及拾取的逐帧对照。

[实际末帧统计](rendering-50/reuse.json)显示，巡港有 535 次、移动主线有 522 次、风灯港有 62 次共享材质命中。这是省去的重复检查次数。两端命中数相同，绘制调用、三角形数没有因此减少。

Web 巡港和移动主线的整帧中位数差距均不超过 0.05 ms。本轮 Web 移动主线交替测试第一次启动时在浏览器退出阶段未返回完整结果，丢弃整组后从 A 重新运行，表中为完整的一组。

Web 仓库第一轮 A 的首帧为 1,549 ms，其余三次为 70–72 ms。整帧中位数两版均为 7.45 ms。包含首帧的完成 FPS 对短回放特别敏感，不能将该项差距解释为稳定提升。

## 双端无头回归

Apple M4，macOS 27.2.1，Chromium 159.0.8154.113 WebGPU 与 QuickJS + Metal，three.js r188。每条路线固定种子 42，640 × 400，含阴影和 HUD，每次提交等队列完成后才画下一帧。每帧执行一个 60 Hz 固定步，不补步。表内依次为**离屏完成 FPS、整帧 P95 毫秒、超过 16.67 ms 的帧数**。含首帧和检查点。截图另跑前缀，不在计时中间读回。

| 路线 | 步数 | WebGPU | Metal |
| --- | ---: | ---: | ---: |
| [巡港](rendering-50/guard.json) | 540 | 59.74 / 7.00 / 2 | 57.22 / 22.93 / 70 |
| [移动主线](rendering-50/main.json) | 1,320 | 59.78 / 9.20 / 2 | 58.83 / 16.89 / 71 |
| [狩猎](rendering-50/rpg.json) | 2,750 | 59.85 / 9.40 / 12 | 57.07 / 24.63 / 343 |
| [救援](rendering-50/rescue.json) | 2,750 | 59.96 / 6.30 / 1 | 57.88 / 22.08 / 287 |
| [风灯港](rendering-50/harbor.json) | 1,800 | 58.17 / 5.30 / 2 | 59.85 / 10.27 / 12 |

[风灯群岛脚本](../tools/three/reference/beacon-replay.mjs)保留 540 步巡港的 19 个检查点。移动主线核对 7 个检查点，两条长路线各 9 个。主线打开闸门、点亮灯塔并到达 Z = −14.24。两条长路线都达到 3 级、300 XP，分别获得 25 金币与羽饰、22 金币与铃铛。逐步渲染和 QuickJS 纯逻辑的整数、枚举、事件和任务一致。Web 小数偏差最大约 1.78 × 10⁻¹⁵。截图 RGB 平均绝对误差按 0–255 计，《风灯港》两帧均小于 0.000004。《风灯群岛》仍有局部高误差像素，均值最高 1.774，峰值 239，尚未达到逐像素一致。

[主线初跑](rendering-50/main-initial.json)与构建和其他验证重叠，Metal 只有 40.02 FPS，P95 为 41.37 ms。此后修复了低层调用未提供计时对象的情况，并用与其他路线相同的最终包串行复跑。两份记录均保留。并行负载和包版本同时变化，不能将两次差值作为代码收益。报告中的 `rev` 是测量时的计划提交 `776b94b`，含当时工作树上的 R50 实现，具体版本以 `buildId` 和 `engineId` 区分。

`replayLagMs` 记录耗时超出模拟时长的部分。例如《风灯港》Web 有约 944 ms 的超时，其中首帧约 650 ms。它不代表交互调度器实际丢步。这里没有显示窗口、移动真机、GPU 硬件时间戳、功耗或独立作者测评。没有测原版 three.js 容量差距。1.0 的万人规模、两倍容量与开发耗时降低 30% 仍待验证。

## 首次运行与复现

```sh
cargo tide starter --host macos --json
cargo tide starter --host web --json
cargo tide verify alpha-1
node tools/three/sdk-usage.mjs
node tools/three/reference/harbor-replay.mjs target/r50/harbor
node tools/three/reference/harbor-arrival.mjs target/r50/harbor
for route in guard main rpg rescue; do
  node tools/three/reference/beacon-replay.mjs "target/r50/$route" "$route"
done
for route in guard main warehouse; do
  node tools/three/reference/material-pairs.mjs target/r50/pairs "$route" macos
  node tools/three/reference/material-pairs.mjs target/r50/pairs "$route" web
done
```

[首帧实验](rendering-50/starter.json)在独立目录用本轮 CLI 和打包改动验证，无相邻 three.js 仓库，初始无 node_modules，已安装系统工具链。首轮按需获取固定 r188 文件和 LICENSE，校验摘要后原子写入缓存。两端共用同一份模板包，各绘制 24 个三角形。缓存预热后关闭上游下载，Cargo 和 npm 也设为离线。各自宿主首帧与复跑图的 SHA-256 一致。未测全新机器安装。额外官方示例仍可能需要完整检出。详见[先决条件与离线模式](../tools/three/native/README.md)和[计时口径](runner.md#continuous-gameplay-replay)。

- Rust 工作区库测试通过 411 项，默认忽略的 15 项另行串行通过。格式检查、三个变更库的 Clippy 严格检查和 Wasm 检查通过。
- 严格 JS 测试通过 694 项，3 个外部游戏源码目录未配置，分别是求是之城、OX 和 Hillclimb。生产包检查覆盖最小 Game、单系统和单独导入 Delivery。公开 SDK 类型检查覆盖 43 个 TS 入口。
- Alpha-1 验收通过。所有图形验证均无头。没有启动可见窗口或模拟器。
