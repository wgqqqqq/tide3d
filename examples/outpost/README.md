# 赤峡 · 沙暴前哨

沙暴期间用铜矿加工 18 块电池。矿山储备 18，工厂备料 12，每 1.25 秒用 3 单位铜矿制作 2 块电池。观察上层铁路变红、指示灯报警。按 **H** 开通下层铁路后，观察货箱沿轨道到厂，转轮再次开始工作。

在仓库根目录按[宿主说明](../../tools/three/native/README.md#开始)准备，任选一个入口。按 **F** 查看矿山或工厂，**N** 查看人员分工，**C** 在晴天触发沙暴，**P** 保存，**R** 重开并覆盖当前存档。

```sh
cargo tide play examples/outpost/main.ts --platform web
TIDE_SAVE_DIR="$HOME/Library/Application Support/Tide3D/Storm-19" cargo tide play examples/outpost/main.ts --platform macos
```

只改[配方](rules.ts)就能调整工艺和物流。更改后请更新 [setup 的存档键](main.ts)，以免读入旧规则下的账本。这里复用了[夜港的班次、库存显示和输入](../industry/shift.ts)，场景、铁路和沙尘来自[独立的表现层](landscape.ts)。
