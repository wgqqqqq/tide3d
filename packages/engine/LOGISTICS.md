# 共享库存和运力

`addLogistics` 托管一条共享原料、工人、余额和运力的生产网络。把它放在常驻关卡，卸载展示区域时生产继续。

```ts
import type { Level } from '@tide3d/engine';
import { addLogistics } from '@tide3d/engine/kits';

export function industry(level: Level) {
  const line = addLogistics(level, 'power-grid', {
    capacity: 12,
    travel: 210,
    burst: 1,
    sites: [
      { id: 'power', stock: 0, batch: 6, price: 16 },
      { id: 'recycle', rank: 1, stock: 0, batch: 6, output: 2, price: 5 },
    ],
  });
  level.onInput('repair', () => line.prioritize('recycle'));
  level.onInput('auto', () => line.prioritize(null));
  return line;
}
```

用 `new Game({ scene, camera, systems: [levels], keys: { KeyA: 'repair', Space: 'auto' } })` 绑定动作。注册生产线后，在 `level.onTick` 中读取 `line.stats`。`shipment.id` 表示目的地，`shipment.elapsed / shipment.duration` 表示进度，空闲时 `shipment` 为 null。送达当步可以接下一单，站点的累计 `delivered` 表示到货量。`sites` 报表保留声明顺序。调试用 `game.snapshot().logistics`。

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| population / seed | 100 / 1 | 工人人数和决策种子 |
| credits / freight / travel | 60 / 2 / 120 | 初始余额、每次出发的运费、运输时长 |
| capacity | 最大 batch 的两倍 | 原料源初始库存和容量，至少能容纳任一整批，最多 200 万 |
| burst | 2 | 竞争时优先通道的连续派单上限，0 禁用，最大 255 |
| sites[].rank | 0 | 同时请求时数值较小者优先 |
| sites[].stock / batch | 4 / 8 | 站点初始库存与整批运量 |
| sites[].input / output / period / price | 2 / 1 / 60 / 8 | 每个周期耗料、产量、时长、成品单价 |

每秒 60 步。所有数值均为整数。人口 1 至 65,536，种子为 u32。其余未注明的参数范围为 0 至 100 万，产量乘单价也受此限。时长、批量和配方用量须大于零。支持 1 至 64 个不同 ID 的站点。

站点库存不超过单程期间的预计用量时排队。默认服务最早的请求，平局按 `rank`、站点 ID 升序。多个站点排队时可优先服务指定站点，达到 `burst` 后服务最早请求。`closeFor(n)` 从下一步起封闭 n 步，0 提前恢复。优先级和封闭只影响未来出发。

采集者每人每步补 1 单位。有运输工且资金和库存足够时发货。加工人员均分到有料站点，余数按稳定顺序轮转。每站至少一人才能生产。当前为单一原料、一个在途批次和固定售价。`supply::Recipe` 和 `supply::Transfer<T>` 处理生产周期、出库与交付，`logistics::Logistics` 负责排队和按岗位分配人力。

用 `game.save()` 和 `game.load()` 随关卡持久化。当前版本只读取 v2 快照。已有项目升级时请为游戏设置新的 `saveKey`，保留旧档供原版本使用。改变配方、配置或站点顺序后请换存档键。独立推进可使用 `new Logistics(options)`、`step()`、`snapshot()`、`restore(saved)`、`dispose()`。[类型和报表字段](logistics.d.ts) · [夜港样例](../../examples/nightport-dispatch/main.ts)。
