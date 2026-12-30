# Orbit Foundry · 星环熔炉

驾驶采矿艇给中央熔炉运送三颗琥珀矿。方向键或 WASD 飞行，到矿台旁按 E 装一颗，飞回中央按 E 交付。三座矿台可任选顺序，已经取走的矿石不会再生。触屏左侧拖动、右侧点按，随时可按 R 或点按 RESET 重开。

第一步移动或交互开始 30 秒倒计时。红色巡航器沿固定轨道飞行，接触一次损失 3 秒，随后有 75 步保护。倒计时归零即失败，同一步的交付无效。重开会清空货舱、交付和粒子，局内时钟归零，宿主 tick 继续。

**首次交付后，熔炉出现电力故障。** 红灯亮起时有两种选择。

- 继续飞行。故障会在 3 秒后自行恢复，这段时间每次撞击损失 6 秒。
- 留在中央，按 F 或点按左下角的维修按钮。采矿艇锁定 1.5 秒，维修进度取代自动恢复倒计时。期间不能移动或交付，任务计时和巡航器照常运行。青色进度条走完后恢复供电。

## 无窗口复现

在仓库根目录使用 [Agent CLI](../../docs/runner.md)。每秒固定 60 步，逻辑检查无需 GPU。

```sh
entry=examples/orbit-foundry
cargo tide simulate --entry "$entry/main.ts" --input "$entry/replay.json" --ticks 392 --headless --json > target/orbit.json
run=$(node -p 'require("./target/orbit.json").runId')
cargo tide inspect scene --run "$run" --tick 100 --json
cargo tide simulate --entry "$entry/main.ts" --input "$entry/repair.json" --ticks 482 --headless --json > target/orbit-repair.json
cargo tide simulate --entry "$entry/main.ts" --input "$entry/timeout.json" --ticks 1811 --headless --json > target/orbit-timeout.json
```

模拟结果 `final.components.orbit` 的 `cargo` 是矿台索引，空舱为 −1。`delivered` 保留真实交付顺序。索引 0、1、2 分别指左、上、右三个矿台。判定取矿与交付时，艇和目标的 XZ 距离须不大于 1.35。计时、碰撞和货舱状态由固定步驱动，渲染只读取结果。

`inspect scene` 的结果直接读取 `components.orbit`。`fault`、`repair` 分别记录自动恢复和主动维修的剩余步数。`fixed` 表示完成过主动维修。`surges` 只统计双倍扣时的撞击，`hits` 包含所有撞击。胜负一旦确定，局内时钟停止，已有粒子仍会消散。

| 回放 | tick | 可核对的状态 |
| --- | --- | --- |
| replay | 0 | ready，空舱，剩余 1800 步 |
| replay | 100、210、320 | 依次装入 0、1、2 号矿 |
| replay | 160、260、380 | 依次交付，最后 won，空舱 |
| replay | 217、339、340 | 两次双倍扣时，随后自动恢复，最后剩 520 步 |
| repair | 161、201、250 | 同时按住上移和点按维修，艇留在中央，维修剩 89、49、0 步 |
| repair | 251、300、350 | 恢复移动，装入并交付 1 号矿 |
| repair | 410、470 | 装入并交付 2 号矿，won，主动维修完成，剩 1150 步 |
| timeout | 42 | 空舱在中央交互，交付数仍为 0 |
| timeout | 1799、1800 | 剩 1 步，随后 lost |
| timeout | 1810 | ready，空舱，剩余 1800 步 |

渲染复核可用 `cargo tide simulate --run "$run" --host macos --json` 和 `--host web`。两条命令都只绘制末帧。逻辑快照、离屏画面和真实输入体验分开验收。
