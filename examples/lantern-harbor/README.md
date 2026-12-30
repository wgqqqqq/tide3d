# 风灯港 · 灯油绕行

在栈桥上看三辆车往返。编号 01 的油车从西库出发，装有唯一一份灯油。趁它尚未取得桥面路权时关闭主桥，观察它从后方绕行。在东库的交接范围内第一次收货后，远处的灯塔才会亮起。已获通行权的车辆可以驶出，玩家可随时重新开放主桥。

| 输入 | 动作 |
| --- | --- |
| WASD 或方向键 | 在栈桥上行走、停步、转身 |
| 点击车身或 E | 对准点击点或画面中央附近的车发射射线，查看编号与当前目的地 |
| C 或底部切车按钮 | 依次跟踪其他车辆 |
| 空格或底部桥梁按钮 | 切换主桥通行状态。红色灯和路面标线表示禁止新车驶入 |

左上角上行显示唯一一笔订单和桥况，下行显示当前跟踪车辆。切换观察目标不会更换承运人。编号 02 和 03 只参与交通。

要自己操作，可在仓库根目录执行 `cargo tide play examples/lantern-harbor/main.ts --platform desktop`，Web 版将平台改成 `web`。这两条交互命令会打开窗口或启动服务。仅复核结果时使用以下无头脚本。

## 无头验证

准备 [WebGPU 与 macOS 运行工具](../../tools/three/native/README.md#开始) 后，在仓库根目录执行。

```sh
node tools/three/sdk-usage.mjs lantern-harbor
node tools/three/reference/harbor-replay.mjs target/r50/harbor
node tools/three/reference/harbor-arrival.mjs target/r50/harbor
```

[脚本](../../tools/three/reference/harbor-replay.mjs) 用[同一组输入](replay.json)在 QuickJS 纯逻辑、WebGPU 和 macOS Metal 上复核 20 个检查点。两个图形宿主以 640 × 400 离屏逐步绘制 1,800 帧，对应 60 Hz 下的 30 秒模拟时间。记录中的时间是离屏完成耗时。实体屏幕刷新、真实指针和手机触控需另验。

- `summary.json` 记录游戏、帧耗时和跨端截图差异。`web.json` 和 `macos.json` 保留逐帧数据。第 445 步和第 1,800 步的 PNG 分别用于观察绕行和点灯。
- `routes.json` 对比同一包、同一种子下绕行和直通的实际入库步。直通对照仅移除开关桥输入，在 QuickJS 纯逻辑与 WebGPU 仅绘制末帧的流程中核对最终状态。按当前路网，直通在第 466 步入库，绕行在第 816 步入库。第 815 步车辆已有返程目标，货物仍在交接区外。核对返程和重复观察均不额外入账。
- `arrival.json` 来自[单独的 WebGPU 检查](../../tools/three/reference/harbor-arrival.mjs)，需要上一步的本地归档。两条路线分别从首帧画到入库后 4 步，记录签收前后各两帧以及签收当帧的 CPU 与队列完成时间。

## 代码边界

[入口](main.ts) 使用 `RoadNetwork` 和 `NetworkFlow` 推进固定步交通。独立的 `Delivery` 读取模拟提交的承运车坐标，确认进入半径 1.3 米的目的地后生成收货事件。场景和 UI 只消费结果。此例观察全车队，所有车辆按 ID 排列。若以后启用筛选窗口，应从权威模拟查询承运人，不能沿用可见槽位索引。

[港口](harbor.ts) 使用程序化几何、静态散布、夕阳与海面着色器、方向光阴影以及光晕精灵。旅人复用[风灯群岛的角色](../beacon-isles/art.ts)。水面用同一太阳方向近似反光。当前片段只验证单一常驻路网、单边封路和一次入库，未接入分区卸载、跨进程车队续档或库存消耗，也未验证完整关卡。
