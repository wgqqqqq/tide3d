# 多船调度与跨岛市场

把市场挂在常驻关卡，岛屿画面可以独立加载与卸载。每岛有一个自主经营的商户，共用一支船队，交易一种货物。商户负责本岛库存和报价，玩家决定下一批货物的调度偏好。

```ts
import type { Level } from '@tide3d/engine';

export function routes(level: Level) {
  const market = level.trade('channel', {
    ships: 3,
    islands: [
      { id: 'port', stock: 24, produce: 4 },
      { id: 'yard', consume: 2 },
      { id: 'mill', consume: 2 },
    ],
  });
  if (!market.stats.tick) market.closeFor(120);
  level.onInput('yard', () => market.prioritize('yard'));
  level.onInput('mill', () => market.prioritize('mill'));
  level.onInput('auto', () => market.prioritize(null));
  return market;
}
```

在 Game 的 keys 中绑定动作，如 `{ KeyA: 'yard', KeyD: 'mill', Space: 'auto' }`。在 `level.onTick` 中读取 `market.stats`，按 `ships[i].from`、`to` 和 `elapsed / duration` 插值。空船回航时 active 为真且 quantity 为零。完整用例见[夜港](../../examples/nightport-trade/main.ts)。

| 范围 | 配置字段 | 默认值 |
| --- | --- | --- |
| 船队 | ships、capacity、travel、freight、credits | 3、4、180、2、240 |
| 商户 | stock、target、produce、consume、period、cash | 0、8、0、0、60、10,000 |

- 2 至 64 个不同 ID 的岛、1 至 64 艘船。所有船从第一个岛出发，航时按单程计算。所有选项为整数，单位为货物件数、信用点、60 Hz 固定步。不同航线目前等时。
- 每步先结算到港船，再由到期商户消费和生产，最后按船号派单。消费不足计入累计 shortage。库存与在途合计达到三倍目标时暂停生产。超过目标的现货可以出售，库存越高卖价越低。缺货商户按包含在途数量的缺口报价，缺口越大出价越高。cash 包含给在途订单锁定的 reserved，商户无力支付时停止下单。decisions 统计商户完成的周期性经营决策次数。
- 每次派单后重新计算余量和价格。只接能覆盖往返运费并获利的订单，优先派往指定岛，其余选本次收益最高的订单，同分按声明顺序。空船没有可售库存时驶向最低报价货源。封航和优先级变更在下一步生效，已出航船只依约履行。调用 `closeFor(0)` 可提前复航。
- 船队出发即支付货款和双程运费，交货才按锁定单价结算。profit 记录累计现金净流量 earned − spent，含在途已付款项。初始现金总额等于商户现金、船队现金与累计运费之和。各岛独立持有有限预算，单向贸易可能在买方用尽预算后停止。当前商户行为为规则驱动。
- `game.snapshot().trade.channel` 提供最近完成步的只读报表。关卡自动推进并保存，换关卡会释放句柄，返回时从保存的步恢复。需要离区继续运营时，将模型留在常驻关卡。独立模型可用 `new Trade(options)`、`step()`、`snapshot()`、`restore(saved)`、`reset()` 和 `dispose()`。改动岛顺序或配置时使用新存档键。

Rust 原生入口为 `tide3d::world::trade::Trade`。在仓库根目录运行 `cargo test --locked -p tide3d-world --lib trade::` 验证守恒、改派和存档。构建 Web SDK 后运行 `node --test tools/three/reference/trade.test.mjs` 验证同一 Rust/Wasm 模拟与关卡 API。参见[公开类型](trade.d.ts)。
