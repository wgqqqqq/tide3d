# 风灯港 · 灯油绕行

港内有 3 辆车和 97 名行人。编号 01 的油车从西库出发，装有唯一一份灯油。趁它尚未取得桥面路权时关闭主桥，观察它从后方绕行。在东库的交接范围内第一次收货后，远处的灯塔才会亮起。已获通行权的车辆可以驶出，玩家可随时重新开放主桥。把两座桥都关上，车会在路口等待。试着去东岸等它，再打开主桥。

| 输入 | 动作 |
| --- | --- |
| WASD 或方向键 | 在栈桥上行走、停步、转身 |
| 点击车身或行人 | 追踪点击射线命中的最近一辆车或一名行人 |
| E | 选择画面中央附近的车辆 |
| C 或底部切车按钮 | 轮换 3 辆车。从行人切回来时选择 01 |
| P 或底部行人按钮 | 首次选择画面中央附近的行人，再按时依次轮换 97 人 |
| V 或底部地图按钮 | 在近景与全景间切换，保持跟踪同一身份 |
| J / L | 观察西岸或东岸，远侧街区退出驻留 |
| F | 从固定岸边恢复跟随，再按切换车辆跟随与常规镜头 |
| X | 切换北桥。两座桥同时关闭时停止新的跨岸通行 |
| 空格或底部桥梁按钮 | 切换主桥通行状态。红色灯和路面标线表示禁止新车驶入 |

左上角上行显示唯一一笔订单和桥况，下行显示目标编号和去向。车辆编号为 01 至 03，行人编号为 P1 至 P97。切换观察目标不会更换承运人。编号 02 和 03 只参与交通。可先按 P 选人，再按 V 查看其在整条步道上的位置。

要自己操作，可在仓库根目录执行 `cargo tide play examples/lantern-harbor/main.ts --platform desktop`，Web 版将平台改成 `web`。这两条交互命令会打开窗口或启动服务。仅复核结果时使用以下无头脚本。

## 无头验证

准备 [WebGPU 与 macOS 运行工具](../../tools/three/native/README.md#开始) 后，在仓库根目录执行。

```sh
node tools/three/sdk-usage.mjs lantern-harbor
TIDE_PREWARM=1 node tools/three/reference/harbor-replay.mjs target/r52/harbor
node tools/three/reference/harbor-closure.mjs target/r52/harbor
node tools/three/reference/harbor-streaming.mjs target/r52/harbor
node tools/three/reference/harbor-detail.mjs target/r52/harbor
node tools/three/reference/harbor-pointer.mjs target/r52/harbor
```

[主回放](../../tools/three/reference/harbor-replay.mjs)用[同一组输入](replay.json)在 QuickJS 纯逻辑、WebGPU 和 macOS Metal 上复核 28 个检查点。两个图形宿主以 640 × 400 离屏逐步绘制 1,800 帧，对应 60 Hz 下的 30 秒模拟时间。记录中的时间是离屏完成耗时。实体屏幕刷新、真实指针和手机触控需另验。

- `summary.json` 记录游戏、帧耗时和跨端截图差异。`web.json` 和 `macos.json` 保留逐帧数据。第 1,141 步和第 1,800 步的 PNG 分别用于观察全景追踪和近景点灯。
- `districts.json` 核对三格的近景和远景、当前驻留、累计回收和随车坐标。第 24 和 44 步西岸建筑已卸载，01 号车不提交绘制，仍能查到它的位置。第 52 步车已进入中区。
- [双桥对照](../../tools/three/reference/harbor-closure.mjs)在第 18 步关两座桥，持续关闭时第 1,800 步仍无入账。若第 600 步恢复主桥，第 1,069 步恰好入账一次。结果在 `blocked.json`。
- [精度对照](../../tools/three/reference/harbor-detail.mjs)在全景镜头用同一组人和车对比原始几何和三格 HLOD。仅测试对照包强制全精度。结果在 `detail.json`。
- [往返对照](../../tools/three/reference/harbor-streaming.mjs)交替切到西岸、东岸、全景，再返回东岸，共 20 轮。结果在 `switches.json`。两个对照都从主回放载入同一归档。
- `tracking.json` 检查第 1,141 和 1,205 步全景中的 100 个身份是否都移动，并核对第 1,100 到 1,235 步间同一行人的位置和实例槽位。全景提交数含 3 辆车。近景记录包含 3 个可查询车号，车模是否提交另由所在格决定。两者都不能证明屏幕无遮挡。
- `pointer.json` 来自[独立 QuickJS 输入测试](../../tools/three/reference/harbor-pointer.mjs)。测试将目标投影到屏幕，注入指针按下和释放，检查行人和车辆命中，并通过 P、C 轮换全部 100 个身份。测试注入只随此脚本打包。
- `routes.json` 对比同一包、同一种子下绕行和直通的实际入库步。直通对照仅移除开关桥输入，在 QuickJS 纯逻辑与 WebGPU 仅绘制末帧的流程中核对最终状态。按当前路网，直通在第 466 步入库，绕行在第 816 步入库。第 815 步车辆已有返程目标，货物仍在交接区外。核对返程和重复观察均不额外入账。

预热开关对照和入库逐帧诊断可另跑 [管线脚本](../../tools/three/reference/harbor-pipelines.mjs) 和 [入库脚本](../../tools/three/reference/harbor-arrival.mjs)，均传入上面的主回放目录。

## 代码边界

[入口](main.ts)和[步道](promenade.ts)各自用一份 `RoadNetwork` 和 `NetworkFlow`，以相同固定步推进车辆和行人。独立的 `Delivery` 用 `flow.get('truck-0')` 查询承运车坐标，确认进入半径 1.3 米的目的地后生成收货事件。相机和 UI 只消费结果。

97 名行人在 68 米的双向步道上持续移动。近景只提取观察窗口内的矩阵，切到全景时提取全部。衣帽与身体分别使用一个 `InstancedMesh`。在命中瞬间用 `flow.keyAt(hit.instanceId)` 把槽位转换为稳定 ID，之后用 `flow.get(id)` 追踪。观察窗口改变会重新压紧槽位，未进入窗口的行人仍由 Rust 模拟。仅在检查点遍历行人视图，核对身份与衣帽实例的平面坐标，误差上限为 0.00001 米。

[港口](harbor.ts)使用程序化几何、静态散布、夕阳与海面着色器、方向光阴影以及光晕精灵。旅人复用[风灯群岛的角色](../beacon-isles/art.ts)。水面用同一太阳方向近似反光。[WorldPartition](../../packages/engine/WORLD-PARTITION.md) 将 5 组建筑按位置分入 3 个格子。近景使用原始几何，远景由 [StaticCluster](../../packages/engine/HLOD.md) 生成合并代理。地基和墙体的近景私有几何随单元销毁，远景代理单独释放。公用模板、路网、海面、车辆模型和灯塔由关卡持有。行人与车辆各有独立的模拟，车辆跨岸使用同一张连通图。整局存读档、库存消耗和远程资源加载仍待验证。
