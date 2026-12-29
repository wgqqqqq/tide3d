# Puddle Pilot · 荷塘跳跳鸭

七跳过塘的 3D 落点游戏。[main.ts](main.ts) 是独立创作的首版。小鸭、移动荷叶、游鱼和瞄准轨迹都用 three.js 几何体组成，飞行由 Rust 固定步物理推进。游戏在落地时算水平距离，自行判定有没有落在荷叶上。

从仓库根目录按[宿主说明](../../docs/gameplay-foundations.zh-CN.md)准备依赖，然后任选一端。

```sh
cargo tide play examples/puddle-pilot/main.ts --platform web
cargo tide play examples/puddle-pilot/main.ts --platform macos
```

左右调整方向，上下调整跳跃距离。空格、E 或屏幕下方按钮起跳。触屏左半边从按下位置拖动瞄准，右侧点按起跳。首跳可以直接跳。后面的荷叶会横移，瞄准它**一秒后**的位置。落在正中有连击加分，三次落水结束。结算后空格再玩，R 随时重开。

## 如何复测

[perfect.json](perfect.json) 只有按键动作，纯逻辑回放可直接用仓库入口。Web 模拟使用浏览器宿主。

```sh
cargo tide simulate --entry examples/puddle-pilot/main.ts --host macos --headless --input examples/puddle-pilot/perfect.json --ticks 1134 --json
cargo tide simulate --entry examples/puddle-pilot/main.ts --host web --input examples/puddle-pilot/perfect.json --ticks 1134 --json
```

检查 `final.components.pilot`，应为 `state=won, stage=7, score=1575, lives=3, streak=7`。窗口回归还检查三次落水、失败和两种重开，见[盲测记录与验证方法](../../docs/alpha-2-pilot.zh-CN.md)。
