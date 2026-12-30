# 单商品市场

用 `addTrade` 把市场挂到常驻关卡。每个站点有独立的库存、预算和报价。`carriers` 给出各运输单元的起始站点，同一站点可以重复。关卡负责推进和存档，场景决定画面中的道路、港口或轨道。

```ts
import type { Level } from '@tide3d/engine';
import { addTrade } from '@tide3d/engine/kits';

export function routes(level: Level) {
  const market = addTrade(level, 'grain', {
    sites: [
      { id: 'farm', stock: 24, produce: 4 },
      { id: 'bakery', consume: 2 },
      { id: 'mill', consume: 2 },
    ],
    carriers: ['farm', 'farm', 'mill'],
  });
  level.onInput('bread', () => market.prioritize('bakery'));
  level.onInput('auto', () => market.prioritize(null));
  return market;
}
```

在 `Game` 的 `keys` 绑定动作，如 `{ KeyA: 'bread', Space: 'auto' }`。在 `level.onTick` 读取 `market.stats`。按 `carriers[i].from`、`to` 和 `elapsed / duration` 插值。空载移动时 `active` 为真且 `quantity` 为零。`sites` 报表保留声明顺序。完整用例见[夜港](../../examples/nightport-trade/main.ts)。

| 范围 | 字段 | 默认值 |
| --- | --- | --- |
| 运输 | capacity、travel、freight、credits | 4、180、2、240 |
| 市场 | price | 6 |
| 每站 | stock、target、produce、consume、period、cash | 0、8、0、0、60、10,000 |
| 每站 | limit | 目标库存的三倍 |

- 配置 2 至 64 个不同 ID 的站点和 1 至 64 个运输单元。时间单位为 60 Hz 固定步，所有数值均为整数。`travel` 是单程时间，各线路等时。
- 每步先交付，到期站点再消费和生产。缺货计入 `shortage`。现货与在途之和达到 `limit` 时暂停本次生产。设为 0 可禁产，最大为 300 万。阈值在生产前检查，完成一批后可能超过阈值。
- `price` 为 2 至 100 万的基准价。现货超过目标时出售余量，库存越多卖价越低。采购按计入在途量的缺口报价，缺口越大出价越高。`cash` 包含为在途订单冻结的 `reserved`，可用余额限制采购量。
- 按 `carriers` 顺序派单，每单后更新报价和可用量。只接能覆盖往返运费并获利的订单，优先满足指定站点，再按本单收益降序和站点 ID 升序选定目的地。无现货可售时空载前往最低报价货源。`closeFor(n)` 和 `prioritize(id)` 下步生效，已承诺订单依约履行。`closeFor(0)` 提前恢复。
- 发车时支付货款和往返运费，到达时按锁定单价结算。`profit` 是已收减已付，包含在途采购成本。商户现金、运输余额与累计运费之和守恒。单向贸易可能耗尽买方预算。
- `game.snapshot().trade?.grain` 提供最近完成步的报表。独立模拟使用 `new Trade(options)`、`step()`、`snapshot()`、`restore(saved)`、`reset()` 和 `dispose()`。当前版本只读取 v2 快照。已有项目升级时请为游戏设置新的 `saveKey`，保留旧档供原版本使用。修改配置或站点顺序后请换存档键。

Rust 的 `trade::Trade` 负责报价、承诺和结算，`supply::Transfer<T>` 负责出库与一次性交付。运行 `cargo test --locked -p tide3d-world --lib trade::` 验证守恒与改派。构建 Web SDK 后运行 `node --test tools/three/reference/trade.test.mjs`。[公开类型](trade.d.ts)。
