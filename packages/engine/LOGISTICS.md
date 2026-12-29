# 多厂调度与共享运力

一个常驻关卡可以托管一条共享补给线。工厂共用原料仓、工人、余额和一辆运输工具。场景对象根据报表显示库存与在途位置，卸载某个展示区域不会停止生产。

```ts
import type { Level } from '@tide3d/engine';

export function industry(level: Level) {
  const line = level.logistics('channel', {
    travel: 210,
    factories: [
      { id: 'yard', stock: 0, batch: 6, price: 16 },
      { id: 'mill', stock: 0, batch: 6, output: 2, price: 5 },
    ],
  });
  if (!line.stats.tick) line.closeFor(240);
  level.onInput('yard', () => line.prioritize('yard'));
  level.onInput('mill', () => line.prioritize('mill'));
  level.onInput('auto', () => line.prioritize(null));
  return line;
}
```

创建游戏时通过 `new Game({ keys: { KeyA: "yard", KeyD: "mill", Space: "auto" } })` 选择动作映射。注册生产线后，在 `level.onTick` 中读取 `line.stats`。运输中的目标为 `shipment.id`，进度为 `shipment.elapsed / shipment.duration`，空闲时 shipment 为 null。送达当步可接下一单，用工厂的累计 `delivered` 判断到货。工厂报表按声明顺序保留。调试用 `game.snapshot().logistics`。

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| population / seed | 100 / 1 | 工人人数和决策种子 |
| credits / freight / travel | 60 / 2 / 120 | 初始余额、每次出发的运费、运输时长 |
| stock / batch | 4 / 8 | 各厂原料初始库存与整批运量 |
| input / output / period / price | 2 / 1 / 60 / 8 | 每个周期的耗料、成品数量、生产时长、成品单价 |

每秒 60 步，数量与时长均为整数。人口 1 至 65,536，种子为 u32。其他参数范围 0 至 100 万，产出乘以单价也受此限。时长、批量和配方用量须大于零。支持 1 到 64 个不同 ID 的工厂。库存不超过单程期间的预计用量时排队。默认先服务最早请求，平局按声明顺序。多家排队时，优先通道最多连续插队两次，然后服务最老请求。切换优先级只影响未来出发。`closeFor(n)` 从下一步起封闭 n 步，0 提前恢复。在途订单会按约送达。

仓库初始满仓，容量为最大批量的两倍。采集者每人每步补 1 单位。派船需要有运输工，且资金与原料足够。工人按岗位需求、职业、体力和同伴关系决定分工，加工人员均分到有料工厂，余数轮转。每厂至少一人才能生产，产能由配方限定。当前仅共享一种原料、固定售价，未模拟空车返程和多船队列。

用 `game.save()` 和 `game.load()` 随关卡持久化。变更配方或工厂顺序时换存档键。独立推进可使用 `new Logistics(options)`、`step()`、`snapshot()`、`restore(saved)`、`dispose()`。关卡托管版本已负责这些调用。[类型和报表字段](logistics.d.ts)。
