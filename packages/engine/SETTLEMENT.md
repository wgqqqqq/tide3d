# 能离开镜头的生产线

一个 Settlement 管一个原料源、一个工厂和一笔同时在途的补给。由宿主提供 Rust 固定步，Web 和 macOS 共用以下 TS。先注册生产线，再注册读报表的回调。

```ts
import type { Level } from '@tide3d/engine';
import { addSettlement, type SettlementOptions } from '@tide3d/engine/kits';

const recipe: SettlementOptions = { input: 2, output: 1, stock: 14 };
export function build(level: Level) {
  const yard = addSettlement(level, 'yard', recipe);
  level.onInput('rescue', () => yard.hire());
  level.onTick(() => {
    const s = yard.stats;
    if (s.tick === 120) yard.closeFor(1080);
    if (s.stalled) console.log(s.stock, s.waiting);
  });
}
```

`addSettlement` 自动推进、随 `game.save()` 存档并在重建时恢复。用稳定且唯一的 ID。区域切换只卸载显示对象，生产线放在常驻关卡。整个关卡退出会释放生产线。离线期间暂停。需要自己管时钟时可直接 `new Settlement(options)`，每步调用 `step()`，用 `snapshot()/restore(save)` 保存和恢复，结束时 `dispose()`。不要给关卡托管版本额外调用 step。

| 可选字段 | 默认 | 作用 |
|---|---|---|
| population / seed | 100 / 1 | 工人数量与决策种子，与显示数量无关 |
| stock / reserve / capacity | 12 / 16 / 24 | 工厂初始原料、源头初始原料、各自容量 |
| input / output / period | 2 / 1 / 60 | 每个生产周期消耗、产出与固定步数。60 步为 1 秒 |
| batch / travel / detour | 8 / 60 / 84 | 满员单批运量、主线与替代路线耗时 |
| crew | 3 | 满载需要的运输工人数，缺员时按人数比例向上取整 |
| credits / hireCost / freight / price | 60 / 20 / 2 / 8 | 初始资金、永久开通费、每次绕行运费、成品单价 |

`closeFor(n)` 从下一步起阻断主线 n 步，0 解除。`hire()` 申请开通备用线路，需要足够资金。滞留的工人会根据库存和岗位重选工作。已有订单按出发时的路线送达。`stats` 是只读报表，可读 `inTransit, elapsed, duration, bypass, remaining, stalled, produced, credits, spent, gatherers, carriers, makers, idle, trust` 等，详见 [类型](settlement.d.ts)。quote 是缺货指示值，销售按 price 结算。

参数使用非负整数，人口 1 至 65536，种子为 u32。其余最多 100 万，产量乘单价也受此限。容量、运量、满载人数、配方数量和时长必须大于零，库存、每次用料与运量不能超过容量。当前版本只读取 v2 快照。已有项目升级时请为游戏设置新的 `saveKey`，保留旧档供原版本使用。更换参数、人口或种子时请使用新存档键。暂不支持动态改配方、多商品竞价和跨设备云存档。

Rust 的 `supply::Recipe` 和 `supply::Transfer<T>` 负责生产周期和一次性交付。备用线路和用工策略由本组件组合。可比较[前哨站](../../examples/outpost/main.ts)与[夜港](../../examples/nightport-storm/main.ts)的使用方式。
