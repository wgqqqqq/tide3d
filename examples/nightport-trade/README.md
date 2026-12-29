# 夜港 · 群岛商路

你经营一支三船商队，负责把灯塔岛的矿石运到船厂和电厂。每船能装四份矿石，单程三秒。离港扣采购款和两枚运费，交易锁定数量、目的地和买家出价。到港收款，船空载返航。出航后改变优先级只会影响下一批订单。

按[宿主说明](../../tools/three/native/README.md#开始)安装依赖后，从仓库根目录启动同一个入口。

```sh
cargo tide play examples/nightport-trade/main.ts --platform web
TIDE_SAVE_DIR="$HOME/Library/Application Support/Tide3D/Islands-21" cargo tide play examples/nightport-trade/main.ts --platform macos
```

| 操作 | 作用 |
| --- | --- |
| A / D | 优先送到船厂 A 或电厂 D，波动更亮的浮标指示后续派单偏好 |
| 空格 | 放手让系统在能盈利的报价中按每船毛利选单 |
| N | 查看 KAI（灯塔岛）、MIRA（船厂）、SOL（电厂）的当前买入、观望、卖出决策和单价 |
| F / M | 跟随一号船或打开海图，再按一次回到全景 |
| P / R | 手动保存或重开并覆盖。重启时读取该宿主的进度，每班结算也会自动保存 |

**第一班**在第七秒结算，需要给 A 送八份、D 送四份。开场等潮水的两秒内按 A。看到三船装货后，按 D 预定第二班。右上角分开显示本班已到货量和在途量（IN）。第二班目标对调，之后每六秒交替一次。**如果你一开始就选 D**，电厂留下的两份库存会减少下一班的采购量。即使两班都给 D 优先权，它也只愿再买六份，第二班合同仍会落空。实际采购受存货、在途承诺与现金限制。

[main.ts](main.ts) 声明市场、玩家输入和逐班任务。[islands.ts](islands.ts) 用普通 three.js 场景对象表现船只、灯塔、工厂和库存，复用《夜港》的天空、水面反射、Bloom 和 HUD。岛屿各自托管一个经营者，决策和船队由 [level.trade](../../packages/engine/TRADE.md) 进行固定步模拟。这里的 NPC 是规则驱动的商户，未接入生成式对话。只有一号船上的[船长](../skybreak/CREDITS.md)使用骨骼模型，其他场景由代码生成。

[双端验收](../../tools/three/reference/trade/README.md)包括存档重启、在途改派保护、跨岛交付与资金守恒。
