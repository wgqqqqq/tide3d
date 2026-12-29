# 夜港 · 暴雨断航

在第 2 秒开始的暴雨中加工 **12 艘船体**。风暴持续 18 秒，30 秒一轮。开局 14 单位木料、60 CR。船坞每秒消耗 2 木料造 1 艘船体，售得 8 CR。暴雨前造出的船体记入总产量，右侧 GOAL 只统计本轮风暴期间的产量。

按[宿主说明](../../tools/three/native/README.md#开始)准备环境。在仓库根目录任选一种方式启动。

```sh
cargo tide play examples/nightport-storm/main.ts --platform web
TIDE_SAVE_DIR="$HOME/Library/Application Support/Tide3D/Storm-19" cargo tide play examples/nightport-storm/main.ts --platform macos
```

1. 留意左侧木料 WOOD，降到 0 时船坞停工。按 **N** 查看采集、运输、加工、休息或待命人数，再按一次收起。
2. 可以等天气放晴，也可以按 **H** 花 20 CR 永久开通绕行。每次绕行另付 2 CR。开通后仍要等实际到货才能复工。早点雇船更容易达标。
3. 按 **F** 到产地查看储量，工厂所在区域会卸载。按 **P** 保存，关闭并重新进入可续玩。再按 **F** 返回查看新库存、产量和余额。程序关闭时暂停。
4. **WASD** 在所在区域驾驶，**M** 切换俯视，**C** 在晴天触发风暴。**R** 重开并覆盖当前存档。每 900 步、申请开通和风暴结束时也会自动保存。Web 使用当前站点的本地存储，与原生端分开。

船体是售出的产品。可见快艇由玩家控制，橙色货船代表正在运输的订单。CREW 是参与后台模拟的工人，人数与可见船数无关。旧版的破障、合同和多船交通测试保留在[七号泊位](../nightport/README.md)，本关单独存档。

[规则与界面](../industry/shift.ts) · [港口和天气](main.ts) · [荒漠小样](../outpost/README.md) · [开发接口](../../packages/engine/SETTLEMENT.md) · [验收记录](../../docs/alpha-2-storm.zh-CN.md)
