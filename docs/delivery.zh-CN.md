# 固定步交接与一次性入库

R50 把移动和结算分开。已有 [Transfer](../crates/tide3d-world/src/supply.rs) 按预定时长交付。[Delivery](../crates/tide3d-world/src/delivery.rs) 适用于会等待、改道、停运的实际运输。它接收固定步的权威 XZ 坐标，在指定承运者首次进入交接区时给目的地入库。渲染、相机、路口授权、预计时长都不触发结算。

## 从 TypeScript 使用

```ts
import { Delivery } from '@tide3d/engine/kits';

const plan = {
  sites: [
    { id: 'in', x: 0, z: 0, radius: 2, stock: 6 },
    { id: 'out', x: 20, z: 0, radius: 2 },
  ],
  orders: [
    { id: 'box', carrier: 'robot', from: 'in', to: 'out', quantity: 4 },
  ],
};
const loads = new Delivery(plan);
loads.stock('in');  // 2
loads.observe(1, 'box', 'robot', { x: 17, z: 0 }); // false
const saved = loads.snapshot();
loads.dispose();

const resumed = new Delivery(plan, saved);
resumed.observe(2, 'box', 'robot', { x: 18, z: 0 }); // true
resumed.observe(3, 'box', 'robot', { x: 19, z: 0 }); // false
resumed.arrival('box'); // 2
resumed.stock('out');   // 4
resumed.dispose();
```

在实际游戏中，每次固定步先推进运动，再把已提交的模拟坐标交给 `observe`。它只返回这一次是否新入库。查询 `arrival` 可得到到站步，未到站时为 `undefined`。奖励、任务与消耗由游戏决定，不要再往同一账本重复增加库存。

在[万人港城](../examples/tide-harbor/main.ts)里，每个具名承运者运送一个货运单位。调用 `vehicles.step(...)` 后执行 `cargo.observeNetwork(vehicles)`，返回本步新增签收数。纯 Rust 对应 `Delivery::observe_fleet(&network)`。它先按持久 ID 核对整批在途订单的位姿，缺车或样本冲突时整批拒绝。传入的路网负责步号，观察窗口和绘制窗口不会排除承运者。全程仍须逐步调用，无法从最后一个位置补算遗漏轨迹。

## Rust 与状态边界

- 纯 Rust 程序使用 `Delivery::from_plan(Plan)` 和 `Delivery::restore(plan, &saved)`。网络车队可以直接调用 `ledger.observe_network(&network, order_id, carrier_id, agent_index)?`，只查询该实体当前步的位姿，无需导出整个车队。应用负责将持久承运者 ID 解析为当前有效的运行期下标。别把槽位或模型 ID 当作存档身份。
- 每份清单处理一种货物，每位承运者一笔货。站点、承运者和订单各用稳定且唯一的非空字符串。建立清单时统一扣除出发地现有库存，禁止挪用在途数量。货物总量和模拟步数必须落在 JS 安全整数范围内。库存默认 0，单笔数量必须为正。
- 站点是互不接触的 XZ 圆，半径在 `[1e-6, 1e9]` 内。每个固定步采样一次，含边界。快速物体可能在两个采样点之间穿过小圆，需调整步长、速度或交接区。这里没有补算缺失轨迹。
- 固定步从 1 开始。同一步可提交多笔不同订单。位置完全相同的重复观察无副作用。冲突样本、时钟倒退、错误承运者和未知标识会报错。成功接收后，库存与到站记录一起更新。同一货物的返程和再次经过不再触发入库。
- 清单存档带版本、规范化配置、各单最近在途或首次到站坐标与库存。恢复时重放观测并核对余额，改变声明顺序不会换单。存档用于一致性检查，未提供防篡改保证。它仅包含交接账本。请同时保存同一步的移动状态和游戏进度。具名路网队列通过 `Network::snapshot` 独立保存。
- 批量调度、多次装运、资产分区回收和双路同时封闭不在本轮交接 API 内。已有经济、物流与商贸的计时模式保持原语义。

## 无头复核

```sh
cargo test --locked -p tide3d-world --lib delivery::
cargo test --locked -p tide3d-js --lib simulation::delivery
node tools/three/build.mjs
node --test packages/engine/delivery.test.mjs
cargo check --locked -p tide3d-three --target wasm32-unknown-unknown
```

[四节点实验与分拣仓反例](../crates/tide3d-world/src/delivery/tests.rs) 分别使用路网和 ECS 运动。前者在 X 为 0、20、40、60 的路线上封闭中间边至第 462 步。以直通首趟行程为依据的计时货单第 231 步已到期，此时车辆仍停在 X = 16。第 663 步取得终点路口通行权，仍未进入半径 3 的交接区。第 667 步看到交接区内的实际位姿并入库。返程第 963 步路网累计行程达 2，目的地实际库存仍只增加 1。等待、在途、到站后反复重建的是交接账本，运动由同一网络持续推进。

分拣仓用两个机器人核对投错站、卸载旧实体、复用槽位及反向声明站点和订单时的结果。另有坏配置、冲突观察、库存与凭据损坏测试。QuickJS 测试覆盖越界输入、释放与重新创建。Wasm 编译检查单独列出，另见 [Rust 测试](../crates/tide3d-world/src/delivery/tests.rs)、[TS 示例](../examples/lantern-harbor/main.ts)和[双端回放结果](alpha-2-rendering-50.zh-CN.md)。
