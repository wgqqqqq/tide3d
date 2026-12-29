# 雾岬中继站

在同一座码头上试三份独立写成的交互脚本。[第一份](one.ts) · [第二份](two.ts) · [第三份](three.ts)

第 24 轮新增的[简版](simple.ts)用 `input.pressed()`、`game.loadOr()` 和 `game.restart()` 实现第一份脚本的交互。入口改为 `simple.ts` 即可试玩，仍共用同一存档槽。这份迁移样例不计入独立创作结果。

按[宿主说明](../../tools/three/native/README.md)准备环境后，从仓库根目录任选一条启动。把 `one.ts` 换成 `two.ts` 或 `three.ts` 即可切换作者。

```sh
cargo tide play examples/relay-station/one.ts --platform web
cargo tide play examples/relay-station/one.ts --platform desktop
```

按住 D 走到右侧设备，按 E 消耗一块电池点亮航标，按 P 保存。按 A 退回左侧，再次启动时应回到保存处。按 R 恢复起始进度。同一存储下三份入口共用 `relay.23.v2`。提前按住 E 需要松开再按。

[场景和 HUD](stage.ts)由试题提供。作者只拿到[任务](../../tools/three/reference/relay/brief.zh-CN.md)、[场景接口](../../tools/three/reference/relay/stage.d.ts)、公开文档、类型和试跑入口。见[双端验收与复跑命令](../../docs/alpha-2-relay.zh-CN.md)。[电池共享](../relay-battery)另有独立的逻辑示例。
