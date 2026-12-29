# 风灯群岛 · Beacon Isles

一个可自由选择路线的原创小型开放世界 RPG。四座岛在同一个场景中，走过木桥就能换区域。美术用 three.js 风格的网格搭建，角色、海浪、风车和灯光都有动画，无外部素材下载。使用 Tide3D 的音效和中文面板。

## 试玩

先按[宿主说明](../../tools/three/native/README.md#开始)准备本地 three.js、Node、Rust 和对应工具链。在仓库根目录选一个入口。

```sh
cargo tide play examples/beacon-isles/main.ts --platform web
cargo tide play examples/beacon-isles/main.ts --platform macos
```

空格或点击黄色按钮出发。方向键或 WASD 移动，E 或空格互动，Q 切换地图，P 暂停，M 静音。**R 会清空本游戏的进度并重开**。收集、开闸和点灯会自动存档。玩家读档回到风灯港，保留任务与物品，巡港员会恢复战斗或巡逻。Web 存档按来源隔离，要跨启动保留进度可在命令前加 `PORT=47842` 固定端口。Web 与 macOS 各存一份。

### 可选支线 · 夺回星章

从风灯港出发，原地就能和左边绿帽子的岚交谈。按 E 开始，继续按 E 阅读并接受委托，X 可以退出交谈。等岚靠近寄居蟹后，连续按几次 F 或点击黄色助攻按钮。站得太远要先走近。战败后靠近岚按 E 重试。战胜后等她回到港口西侧，按 E 领取巡港星章。交谈、接取、双方出招、胜负和领取都会自动保存。支线可以跳过。

### 小队任务 · 风暴来信

1. 领到星章和 12 金币后留在港口。按 B 打开商店，按 1 买潮声杖（8 金币），按 2 买雷晶（每枚 2 金币），按 3 可以半价卖回雷晶。先买武器再补给。
2. 按 I 切换到背包，按 1 装备潮声杖，按 X 关闭。队员礁和霄会从港口沿桥出发。商店与背包开启时暂停移动和战斗。
3. 向左过桥进入绯樱林。守卫礁吸引雾灵，治疗者霄优先照顾伤员。按 F 施放潮汐波，H 投掷雷晶。走远后队员返回桥头，若败退可在林内按 E 重试。
4. 胜利获得 6 金币、100 经验和一枚潮心戒。按 I、3、X 装备指环，回港按 E 报捷。获得绯樱冠，再得 100 经验。角色达到 3 级，共获得两个技能点。
5. 在「风暴来信」中选 1 讨伐或 2 救援。选择前可按 X 返回，在港口按 E 再次打开。选定后锁定路线并存档。按 K 打开技能树，先按 1 学叠浪，再按 2 学裂潮或 3 学飞沫，按 X 关闭。两条任务路线都可以自由选技能。
6. 两条路线都从港口沿右侧木桥去向阳磨坊。**讨伐**时等弓手凌接战，多次按 F 配合击败雷鸟，获得雷羽披风和 8 金币。**救援**时走近金色幼鸟按 E，陪它沿桥往左回港，别离开太远。送达获得风铃和 5 金币。两项委托各奖励 100 经验，背饰自动装备。风暴结束后沿北桥点灯。
7. 按 R 清档再玩另一条路线。玩家读档回港，原有任务、装备、技能、职业状态、分支、世界时钟与最近检查点的护送位置保留。未接受东岛路线仍可独立通关。

### 主线 · 点亮灯塔

1. 东西两岛各有一枚风印，走近自动拾取，顺序自选。三枚珊瑚贝是可选目标，分别在港口南岸和东西两岛外侧。
2. 回港后沿石道向北，到红色风门前按 E。等栅栏放下，信使随即出发。若离得太远，回到信使身边再一起走。

   也可在北桥用 J 击打风门，每击扣 1 点耐久。任务条件未满足时至少保留 1 点，满足后击破就能通行。G 修满至 3，不会自动关闸。按 T 关闸，门下有玩家或信使会拒绝关闭。修复并关闸后可再按 E 开闸，任务奖励只结算一次。存档保留耐久和开关状态，开闸动画中途恢复时从关闭状态继续。
3. 到北岬塔下等蓝帽信使送来灯芯，按 E 点灯。可以查看海贝收集进度，按 R 再来一局。

## 看代码

| 文件 | 关注点 |
| --- | --- |
| [guard.ts](guard.ts) | 用 `addNPC` 定义巡逻和台词，`huntQuest` 负责追敌与返程。由应用决定何时隐藏寄居蟹、如何结算奖励 |
| [harbor.ts](harbor.ts) | 角色和寄居蟹造型、攻击、海星、奖励和战败动作 |
| [main.ts](main.ts) | 一个 `Game`、一个关卡，使用公开 SDK 处理输入、任务、存档、护送、相机与重开 |
| [world.ts](world.ts) | 沿海岸合并静态碰撞块，使用同一份可行走区域初始化 Rust 导航网格。[闸门](../../packages/engine/SCENES.md)开启时立即更新网格，静态盒由下一个物理步提交 |
| [art.ts](art.ts) | 程序化岛屿、树木预制体、风车和庆祝特效，使用普通 `Object3D`，没有平台分支 |
| [hud.ts](hud.ts) | 多个 `GamePanel`，按状态变化重绘，按钮复用键盘动作 |
| [campaign.ts](campaign.ts) | 装备与掉落、技能树、六段任务和小队职业 |
| [east.ts](east.ts) | 讨伐与救援、天气、区域及各自奖励 |
| [roost.ts](roost.ts) | 雷鸟、幼鸟、背饰和攻击反馈 |
| [journal.ts](journal.ts) | 技能树、背包、商店和选择面板 |
| [adventure.ts](adventure.ts) | 商店、背包、区域、进度、技能与战斗反馈 |
| [rpg-replay.json](rpg-replay.json) | 2,750 步串联交易、职业小队、升级、重击技能、雷鸟和点灯 |
| [rescue-replay.json](rescue-replay.json) | 2,750 步选择飞沫和幼鸟救援路线，等待后同行归港 |
| [guard-replay.json](guard-replay.json) | 540 个模拟步完成委托、助攻、返程和领奖 |
| [replay.json](replay.json) | 从港口南岸出发，先东后西，收齐海贝并点灯 |

关卡拥有巡逻、输入、物理和导航。游戏拥有共享预制体。移动玩家由物理驱动，信使由 `GridNavigator` 控制。Rust 负责寻路和战斗，TS 负责沿路径移动、对话与任务流、呈现和闸门联动。地图上的 26 棵树由 `level.detail` 在渲染前自动选档。碰撞覆盖岸线、通道和部分建筑，装饰物不逐一配置。四岛常驻，本例不验证大地图流送、动态人群避让或跨端云存档。

## 复跑

```sh
node tools/three/build.mjs
cargo build --locked --release -p tide3d-js --bin tide-view
TIDE_ATMOSPHERE_GPU=1 TIDE_DETAIL_GPU=1 TIDE_PREFAB_GPU=1 TIDE_SCATTER_GPU=1 PLAYWRIGHT_PATH="$(npm root -g)/playwright/index.mjs" npm test --prefix packages/engine
node tools/three/reference/beacon.mjs all hunt
node tools/three/reference/beacon.mjs all rescue
```

[双端验证](../../tools/three/reference/beacon.mjs)需要 [Playwright 和 WebGPU 浏览器](../../docs/compare.md)。首个参数还可以是 `web` 或 `macos`，第二个参数默认 `hunt`。按顺序运行两条命令，让原生窗口保持焦点，失焦时游戏会主动暂停。每条路线在每端分别检查 70 个节点，包含风印不足时的保护、风门耐久读档、击破、修复、阻止夹人、关闸和再开闸。使用隔离存档，经过巡港战斗、击败雾灵和选择技能后三次重进，最后护送、点灯和清档。Web 使用浏览器键鼠，macOS 通过 QuickJS 宿主注入键鼠事件。验证包仅追加[观察与输入脚本](../../tools/three/reference/beacon-probe.js)，不修改游戏状态。交互以任务状态、装备、技能和胜负为准，动画与输入时刻允许浮动。输出位于 `target/beacon-check/run-*/`，包含各阶段画面和 `report.json`。

四条独立的 60 Hz 回放用于检查固定模拟。下面以讨伐路线为例。救援替换成 `rescue-replay.json`，巡港支线用 `guard-replay.json` 和 540 步，跳过支线的主线用 `replay.json` 和 1,320 步。

```sh
cargo tide simulate --entry examples/beacon-isles/main.ts --input examples/beacon-isles/rpg-replay.json --host macos --ticks 2750 --headless --json
cargo tide simulate --entry examples/beacon-isles/main.ts --input examples/beacon-isles/rpg-replay.json --host web --ticks 2750 --json
cargo tide inspect scene --run <runId> --tick 810 --json
```

把 `<runId>` 换为对应运行编号。第 810 步查看 `parties.west.allies`，礁和霄都锁定 `violet`，礁的仇恨为 24，霄实际恢复了 2 点生命。`campaigns.keeper.cooldowns.wave` 还剩 75 步。两条路线结束时队员生命 19 和 17，累计有效治疗 12，玩家 3 级、300 经验，六个任务均完成。讨伐结余 25 金币并持有雷羽披风，救援结余 22 金币并持有风铃。两条回放都刻意卖出、再买回一枚雷晶并尝试超额消费，实际游玩余额随交易变化。检查战斗和任务字段逐项相等，角色位置允许 1e-9 世界单位误差。固定模拟中 Web 只画末帧，macOS 无头运行，完整游戏画面见单独的交互验证。
