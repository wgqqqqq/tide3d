# 夜港 · 双厂争一船

一艘货船把同一种矿石送到船厂 A 和电池厂 D。每单运 6 单位矿石，船期 3.5 秒，发船扣 2 CR。船厂每秒用 2 份矿石造 1 艘船体，售 16 CR。电池厂每秒用 2 份矿石做 2 块电池，每块售 5 CR。由于货船往返比工厂消耗原料慢，选择不同的收货顺序会改变停工时间、产量和收入。

在仓库根目录按[准备说明](../../tools/three/native/README.md#开始)安装运行环境，任选一种方式启动。

```sh
cargo tide play examples/nightport-dispatch/main.ts --platform web
TIDE_SAVE_DIR="$HOME/Library/Application Support/Tide3D/Dispatch" cargo tide play examples/nightport-dispatch/main.ts --platform macos
```

- 第一班限 21 秒，目标是 9 艘船体和 6 块电池。开场暴雨封航 4 秒，按 **A** 优先供船厂，**D** 优先供电池厂，**空格** 改为先到先服务。按 A 保持优先能完成首班。每连续两次优先派单后，会轮到最早请求的工厂。后续每班 14 秒，两套目标交替，第二班要造 3 艘船体和 18 块电池。
- **TO** 表示本单收货厂，**NEXT** 显示调度偏好。出航后更改偏好只影响未来派单。右上角看本班进度与库存，左上角是航线、资金和工人总数。
- 按 **F** 在工厂和矿石产地间切换，观察送货、工人换岗和重新挂载的货架。**N** 查看人员分工，**M** 切换俯视，**L** 开关追踪船只的聚光灯。
- 按 **P** 保存，重新进入自动续玩。在途目的地、货物和进度随档恢复。每 900 步及每班结束也会自动保存。**R** 重开并覆盖存档。关闭程序时暂停。浏览器与原生程序各自保管存档。

[生产线声明、调度和合同](main.ts)与[场景](harbor.ts)分离。采用 [level.logistics](../../packages/engine/LOGISTICS.md) 托管 100 名模拟工人。画面中的调度员为单个骨骼角色。天空、码头、信号牌、雨和船体由代码生成。动态聚光灯没有开启投影纹理或阴影。

调度员直接复用 [aviator.glb](../skybreak/aviator.glb)，其网格、骨骼和基础动作改编自 © 2017 Cesium 的 [Cesium Man](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CesiumMan)，由 Tide3D 改制飞行服、材质和动作。许可为 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。分发时请保留[完整署名](../skybreak/CREDITS.md)。

[双端回放说明](../../tools/three/reference/dispatch/README.md)
