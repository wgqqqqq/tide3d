# 根据实际位置交付

`Delivery` 记录单一货物的一批在途订单。创建时一次性从各起点预扣货物。每个固定步把移动系统给出的 XZ 坐标交给账本。首次采样到指定交接圆内（含边界）才会入库。未进入、重复上报和返程均不会再次入库。纯 Rust 游戏可直接使用 `tide3d_world::delivery::Delivery`。

```ts
import { Delivery } from '@tide3d/engine/kits';

const loads = new Delivery({
  sites: [
    { id: 'store', x: 0, z: 0, radius: 2, stock: 4 },
    { id: 'bench', x: 60, z: 0, radius: 2 },
  ],
  orders: [
    { id: 'parts', from: 'store', to: 'bench', carrier: 'cart', quantity: 2 },
  ],
});
game.onTick(({ tick }) => {
  flow.step();
  // 这里的单车路网返回完整模拟坐标。不要从裁剪后的画面取位置。
  const cart = flow.agents[0];
  if (loads.observe(tick, 'parts', 'cart', cart)) {
    console.log(loads.arrival('parts'), loads.stock('bench'));
  }
});
```

传入和站点相同坐标系内的权威位置。[具名路网](NETWORK.md)可直接用 `flow.get('cart')` 获取指定承运者的坐标，观察窗口外同样可查。匿名路网由应用维护承运者 ID 与移动实体的映射。每个承运者在同一批次内只接一个订单。一次上报核对订单、承运者和目的地。固定步从 1 开始，按时间顺序提交。同一步重复相同输入无副作用，冲突输入会报错。采样不做线段扫掠，交接区须足够大或让承运者停车。不同站点的交接圆不能接触或相交。

整支具名车队可以在每次 `flow.step()` 后调用 `loads.observeNetwork(flow)`。它按持久 ID 在 Rust 内查找所有在途订单的承运者，使用路网已提交的步号和位置，返回本步新增签收数。即使绘制窗口为空，车队仍会交付。缺少任一在途承运者、步号不合法或样本冲突时整批拒绝，先前的库存保持不变。一次跨多步的 `flow.advance()` 无法补回中途采样。参见[万人港城](../../examples/tide-harbor/main.ts)。

把 `loads.snapshot()` 返回的字符串与同一步的移动系统状态一起存储。可以调用 `loads.restore(saved)` 或 `new Delivery(plan, saved)`。站点、承运者和订单 ID 必须稳定，数组声明顺序可以改变。账本不会保存路径、车队或场景。重建视图时无需重建账本。关卡内用 `level.own(loads)` 管理本关生命周期，跨关持久账本由上层持有，最后调用 `dispose()`。

用 [`level.world`](WORLD-SAVE.md) 把具名车队和账本放在同一个关卡存档时，在 `validate` 中调用 `loads.assertAt(flow.stats.tick)`。未签收的订单都须有当前固定步的位置，已签收的凭证可以早于当前步。零步仅接受尚未观察的初始账本。该检查不替代应用对路线、目标和承运实体的核对。纯 Rust 对应 `Delivery::validate_at`。

账本不自动调度车辆或发起下一轮订货。需要定时供需和市场结算时参阅 [Trade](TRADE.md)。要在画面中查看实际交付，参阅[风灯港](../../examples/lantern-harbor/README.md)。
