# Alpha-2 第三十四轮 · 通用能力与玩法边界

[研发计划](engine-plan.zh-CN.md) · [创作入口](../packages/engine/README.md) · [模拟协议](simulation-protocol.md) · [本轮结果](gameplay-boundaries/verification.json)

从 `808b4c8` 开始，Alpha 阶段的自有接口允许直接替换。保留 RFC 的 TS 创作、Rust 独立执行、单一写入方和固定步。此次只迁移既有场景与回归工具。没有增加玩法。

## 如何选择能力

普通 Three 场景照旧传给 `Game`。只需要传感器时，`level.body(mesh, { type: 'sensor', onEnter, onExit })` 就够了。一次性消费、具体任务、库存不足时是否允许拾取由应用选择。下面在已有场景中组合一个计数目标和巡逻角色，`player`、`beacon` 和 `guide` 是现有三维对象，`grid` 是已建好的寻路网格。

```ts
import { Game, Goals, levels, physics, addNPC, addPickup } from '@tide3d/engine';

const goals = new Goals().add('lit');
const game = new Game({ scene, camera, systems: [levels, physics], progress: goals, saveKey: 'trail.v2' });
game.levels.add('trail', level => {
  level.add(player, beacon);
  level.character(player);
  addNPC(level, 'guide', guide, { grid, patrol: [[1, 0], [3, 0]] });
  addPickup(level, beacon, { onCollect: () => goals.advance('lit') });
});
game.levels.go('trail');
game.start();
```

`addPickup` 在首次接触时先隐藏、解除挂接，再通知应用。需要先判断背包容量或筛选角色时直接使用 `sensor`，检查成功后再自行销毁。以上片段仅展示装配，移动、物体生成和恢复规则由应用提供。

## 替换旧接口

| 原调用或隐式行为 | 当前入口 | 状态和规则归属 |
| --- | --- | --- |
| `level.trade`、`level.logistics`、`level.settlement` | `addTrade(level, id, options)`、`addLogistics`、`addSettlement` | [市场](../packages/engine/TRADE.md)用 `sites` 和显式起点 `carriers`，生产网络用 `sites`。各组件独立拥有经济账本 |
| `level.rpg`、`level.buildSite` 和各自的余额接口 | `addRPG`、`addBuildSite`，通过 `.inventory` 操作 | [库存](../packages/engine/BUILDING.md)接受普通数量表或已有 `Inventory`。后者是借用，外部持有者负责存档。装备由 RPG 独占 |
| `level.npc` 和内建狩猎规则 | `addNPC(level, id, object, options)`，`getNPC(object)` | 行为工厂按需传入 `behavior`。狩猎选择 `huntQuest(...)`，奖励和目标显隐由游戏决定。观察 `snapshot().components['npc:角色ID']` |
| `level.clock`、`escort`、`party`、`combat`、`thirdPerson` | `addClock`、`addEscort`、`addParty`、`addCombat`、`addThirdPerson` | 从 `@tide3d/engine/kits` 导入，把 `level` 作为第一个参数。时钟、组队等独立组件按各自生命周期托管 |
| `trigger`、`game.onPickup`、默认销毁 | `sensor` 加 `onEnter`、`onExit` 或显式 `addPickup` | Rust 只算重叠和穿越。SDK 分发 `sensorEnter` / `sensorExit`。同一步中取消的句柄不会投给复用槽位的新对象 |
| `game.quests` | 创建 `Goals` 并传给 `new Game({ scene, camera, progress: goals })` | 进度模型可省略或自行实现。基础存档没有任务字段，进度源使用同步 `initial / snapshot / restore` |
| `Traffic` 别名 | `MirroredCircuit` | 双环属于可选的布局预设。普通路网用 `RoadNetwork` 和 `NetworkFlow` |

物理提交、角色回读和只读查询统一使用 v2。操作码 3 和事件 2 停用。升级须同步重建 SDK、Wasm、原生宿主与游戏包。`Game` 存档外层为 v2，默认键 `tide3d.save.v2`。经贸三个模型、建造、NPC 的组件快照用 v2，RPG 用 v3，独立 Inventory 用自己的 v1。旧格式不会自动迁移。现有样例换新键，旧文件保留。应用自定义的 `data` 字段仍由应用解释。

就绪后，活动关卡只保存当前注册的组件。进入时未激活的其他关卡保留原数据。构建时通过 `whenReady` 或 `onReady` 声明延迟挂载。等待中或挂载失败时保留未认领的键，以免暂缺资源造成丢档。已保存后才追加注册的组件仍读该次进关的初始快照。

## 引擎边界与回归依据

- Rust [supply](../crates/tide3d-world/src/supply.rs) 提供生产周期、在途所有权和封闭倒计时。[工人调度](../crates/tide3d-world/src/workforce.rs)以可配置任务数、班次与协作为输入。[生产岗位](../crates/tide3d-world/src/workforce/production.rs)独立定义分工。成本、定价、订单优先级留在相应策略中。市场仍是单商品，生产物流仍一次处理一笔在途订单。没有把模拟账本和物品背包暗中合并。
- [Level](../packages/engine/levels.js) 管理挂载、回调、检查与存档。[组件绑定](../packages/engine/components.js)负责把可选规则接入生命周期。静态角色不注册空的固定步回调，交互查询只遍历处理交互的对象。
- [打包回归](../tools/three/native/game.test.mjs)检查生产包中真正输出的模块。用相同打包器、同一 Three 核心，入口仅导入 `Game` 并赋给全局变量，JS 从 511,321 B 变为 460,140 B。单独使用 `addNPC` 仅保留 `navigator.js` 与 `npc.js` 两个引擎模块。此结果只适用于当前压缩打包方式，未衡量裸 ESM 加载、原生二进制或 Wasm 体积。

## Web 与 macOS 验收

使用同一台 Apple M4、Chrome WebGPU 与 QuickJS/Metal。下表按每端计数。脚本输入回放、离屏末帧和实际窗口捕获分开记录。部分回放使用观察器包，单独记录原包与验证包的构建 ID。

| 现有样例 | 每端检查 | 核心观察 |
| --- | ---: | --- |
| 风灯群岛 | 狩猎 70、救援 70 | 败退、重试、协助、小队、商店、分支、跨进程重载、通关重开。两端比较选定业务字段 |
| 林火守夜 | 26 | 采集、建造、暂停、读档、防守胜利、失败和重开。另以原生离屏重复建拆 100 次 |
| 中继站电池 | 11 | 同一库存预留、撤销、建造、拆除、完工及三次内存重载。仅抽检中继站和参照物像素 |
| 松岛营地、回声阵列 | 12、8 | 分区、导航、退料、重建、掩码和传感器查询 |
| 赤峡与夜港断航 | 各 11 | 固定 100 人，沙暴铁路与暴雨航运，停产、改道、跨进程读档和复产 |
| 夜港双厂、群岛商路 | 各 2 种策略 × 14 | 同一策略逐检查点比对两端状态，调换优先站点改变结果 |
| 灯塔值夜人、云港空邮 | 240 步、320 步 | 固定输入，两端各渲染一个末帧，核对进度、事件和场景位置 |

在 12 组场景和策略中，每端共检查 275 个状态点。另有两组固定步末帧，两端进度和事件一致，局部和世界位置的最大绝对差均不超过 1.8 × 10⁻¹⁵。305 项 Rust 库测试和 356 项 Node 测试通过，42 个 TS 入口通过严格类型检查，Alpha-1 验收通过。

双厂优先站点从船厂换为电池厂时，结余从 224 变为 188。群岛商路的交付量从 24 变为 22，利润从 192 变为 180。相同策略下 Web 和 macOS 的状态一致，四组共 56 对画面的报告 MAE 均为 0。林火守夜两端的 1280 × 800 防御截图有可见差异，Web 为 16∶9 画面保留上下边带，原生填满窗口，HUD 位置随之改变。动画采样时刻也有差异。

初跑中救援路线在窗口暂停后超时，林火守夜发生横向输入偏移，导致建造位置错误。自动化窗口回放改为使用已有 `TIDE_VIEW_SURFACE_REPLAY` 隔离桌面输入和失焦，遮挡时等待窗口恢复。未修改正常游玩的失焦规则。人工键鼠、移动真机、全画面像素一致和帧率未在本轮验收。

## 复跑

先按[宿主说明](../tools/three/native/README.md)准备依赖。窗口任务逐个执行，避免互相遮挡。

```sh
node tools/three/build.mjs
cargo build --locked --release -p tide3d-js --bin tide-js --bin tide-view --bin tide-agent
cargo test --locked -p tide3d -p tide3d-world -p tide3d-three -p tide3d-js --lib -- --include-ignored --test-threads=1
node tools/three/sdk-usage.mjs
node --test packages/engine/*.test.mjs packages/engine/test.mjs packages/three/*.test.mjs tools/three/native/game.test.mjs tools/three/reference/{trade,logistics,settlement,vault,traffic,freighters}.test.mjs examples/nightport/operations.test.mjs examples/relay-battery/relay.test.mjs
cargo tide verify alpha-1
r=tools/three/reference
node "$r/beacon.mjs" all hunt
node "$r/beacon.mjs" all rescue
TIDE_VIEW_SIZE=1280x800 node "$r/emberwatch.mjs" all
node "$r/emberwatch-lifetime.mjs"
node "$r/relay-battery.mjs"
node "$r/frontier-lab.mjs"
node "$r/overlap-lab.mjs"
node "$r/settlement/run.mjs" outpost 100 both hire
node "$r/settlement/run.mjs" nightport-storm 100 both hire
node "$r/dispatch/run.mjs" both both
node "$r/dispatch/verify.mjs"
node "$r/trade/run.mjs" both both
node "$r/trade/verify.mjs"
for host in web macos; do
  cargo tide simulate --entry examples/night-watch/main.ts --input examples/night-watch/route.json --host "$host" --ticks 240 --json
  cargo tide simulate --entry examples/sky-post/main.ts --input examples/sky-post/replay.json --host "$host" --ticks 320 --json
done
```
