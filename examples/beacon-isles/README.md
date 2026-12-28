# 风灯群岛 · Beacon Isles

一个可自由选择路线的原创小型开放世界。四座岛在同一个场景中，走过木桥就能换区域。美术用 three.js 风格的网格搭建，角色、海浪、风车和灯光都有动画，无外部素材下载。使用 Tide3D 的音效和中文面板。

## 试玩

先按[宿主说明](../../tools/three/native/README.md#开始)准备本地 three.js、Node、Rust 和对应工具链。在仓库根目录选一个入口。

```sh
cargo tide play examples/beacon-isles/main.ts --platform web
cargo tide play examples/beacon-isles/main.ts --platform macos
```

空格或点击黄色按钮出发。方向键或 WASD 移动，E 或空格互动，Q 切换地图，P 暂停，M 静音。**R 会清空本游戏的进度并重开**。收集、开闸和点灯会自动存档。读档回到风灯港，重新生成角色，保留任务与物品。Web 存档按来源隔离，要跨启动保留进度可在命令前加 `PORT=47839` 固定端口。Web 与 macOS 各存一份。

1. 东西两岛各有一枚风印，走近自动拾取，顺序自选。三枚珊瑚贝是可选目标，分别在港口南岸和东西两岛外侧。
2. 回港后沿石道向北，到红色风门前按 E。等栅栏放下，信使随即出发。若离得太远，回到信使身边再一起走。
3. 到北岬塔下等蓝帽信使送来灯芯，按 E 点灯。可以查看海贝收集进度，按 R 再来一局。

## 看代码

| 文件 | 关注点 |
| --- | --- |
| [main.ts](main.ts) | 一个 `Game`、一个关卡，使用公开 SDK 处理输入、任务、存档、护送、相机与重开 |
| [world.ts](world.ts) | 沿海岸合并静态碰撞块，使用同一份可行走区域初始化 Rust 导航网格。闸门动画完成后同一步撤销阻挡和更新网格 |
| [art.ts](art.ts) | 程序化岛屿、树木预制体、风车和庆祝特效，使用普通 `Object3D`，没有平台分支 |
| [hud.ts](hud.ts) | 三块 `GamePanel`，按状态变化重绘，按钮复用键盘动作 |
| [replay.json](replay.json) | 从港口南岸出发，先东后西，收齐海贝并点灯 |

关卡拥有巡逻、输入、物理和导航。游戏拥有共享预制体。移动玩家由物理驱动，信使由 `GridNavigator` 控制。游戏层只描述开闸条件和护送范围。寻路在 Rust，沿路径移动和闸门联动在 TS。碰撞覆盖岸线、通道和部分建筑，装饰物不逐一配置。四岛常驻，本例不验证大地图流送、动态人群避让或跨端云存档。

## 复跑

```sh
node tools/three/build.mjs
cargo build --locked --release -p tide3d-js --bin tide-view
npm test --prefix packages/engine
node tools/three/reference/beacon.mjs
```

[双端验证](../../tools/three/reference/beacon.mjs)需要 [Playwright 和 WebGPU 浏览器](../../docs/compare.md)，可追加 `web` 或 `macos` 单独运行。验证构建只追加[观察与输入脚本](../../tools/three/reference/beacon-probe.js)，不改坐标、任务或存档。Web 用浏览器键鼠，macOS 用 QuickJS 宿主键鼠入口，分别刷新页面和退出后新启进程。用隔离存档检查 19 个节点，含关门受阻、暂停、静音、先西后东收集、读档、开闸、护送、点灯和重开。对比玩法字段，位置与动画时间允许浮动。输出到 `target/beacon-check/run-*/`，包含截图、原生渲染目标信息及 `report.json`。普通游戏构建不含验证脚本。

另一条路线用 60 Hz 固定步输入，检查任务和对象，不以帧率为验收条件。

```sh
cargo tide simulate --entry examples/beacon-isles/main.ts --input examples/beacon-isles/replay.json --host macos --ticks 1320 --headless --json
cargo tide simulate --entry examples/beacon-isles/main.ts --input examples/beacon-isles/replay.json --host web --ticks 1320 --json
cargo tide inspect scene --run <runId> --json
```

期望 `final.quests` 中 `wind=2`、`shells=3`、`gate=1`、`beacon=1`，且没有诊断。把 `<runId>` 换为上一步的运行编号。场景里能按 `gameIds` 找到 `north.gate`、`player`、`courier` 和五件物品。按 `tags` 筛选 `friend`、`wind`、`shells` 和 `passage`。
