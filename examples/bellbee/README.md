# Bellbee · 花铃蜂

暮色降临，花铃蜂要唤醒三座莲池。入口是 `main.ts`，场景、角色、水纹、像素面板和短音效均由程序生成，Web 和 macOS 共用。

## 怎么玩

用方向键、WASD 或点击左下箭头，每次飞到上、下、左、右相邻的一片绿叶。移动免费，不能落在水里或花上。按空格、回车或点击右下的 RING，让圆圈里的粉色花苞绽放，同时让圈里的白花合拢。下方的 OPEN 和 CLOSE 分别预告会打开、合拢多少朵花。空圈不会消耗铃声。

所有花同时开放就过关，最后一次铃声也算。铃声耗尽仍有花苞就失败。Z 或 UNDO 撤销最近一次敲铃并飞回敲铃点。R 或 RETRY 重开本关。过关后按空格或点 NEXT 进入下一池，失败后空格重试，三池全部开放后空格或 R 从头开始。

## 复现路线

方向用箭头表示，★ 表示空格。每个符号按下再松开一次。回放时 ↑ ↓ ← → ★ 对应 `up down left right jump`。例如第一个动作在 tick 1 按下、tick 2 松开，之后每 12 tick 按下一个动作即可。逻辑按按下边沿推进，动画不阻塞后续输入。

| 池塘 | 从初始位置开始 | 每次敲铃后的开放数 | 结算 |
| --- | --- | --- | --- |
| 1 COVE | ★ → ↑ ↑ → → ↓ ↓ → ★ | 3、6 | cleared |
| 2 TANGLE | ★ ↓ → ↓ → → ↑ → ↑ ★ → ↑ ↑ ← ← ↓ ← ↓ ★ | 3、3、6 | cleared |
| 3 CROWN | ★ ↑ → → ↓ ★ ↑ → → ↓ ★ ↓ ↓ ↓ ← ← ↑ ★ | 3、2、4、7 | won |

表中每两行之间再按一次 ★ 进入下一池。第二关中途会有两朵白花暂时合拢，第三关的中心白花也需要响两次。

首关原地连按两次 ★ 会得到 `lost`，开放数和剩余铃数都为 0。此时按 Z（`undo`）回到 `playing`，剩 1 次铃声、3 朵花开放。按 R（`restart`）恢复首关初态。

## 观察

读 `game.snapshot().components?.run`。关卡内坐标从左上角 (0,0) 起，向右 x 递增，向下 z 递增。

- `stage` 从 1 到 3，`name` 是池名，`phase` 取 playing、cleared、lost 或 won。
- `bee` 是当前落点，`flowers` 列出各花的 x、z、open。三关蜜蜂的初始位置都是 (1,2)。
- `opened` 和 `total` 表示已开花数和总数，`ringsLeft` 和 `ringsUsed` 表示剩余、已用铃数。新一局的 `retries` 从 0 计，跨池累计。
- `targets` 列出当前圆圈覆盖的花和敲铃后会否打开的 `willOpen`。实际范围由 `overlapSphere` 查询静态花位，再按当前池塘筛选。
- `controls` 给出 pad、commands、status 的归一化面板边界，首帧绘制前可能是 null。命中点按各自面板的左上角加宽高比例换算。方向区上、下、左、右中心约为 (0.50,0.25)、(0.50,0.84)、(0.15,0.54)、(0.85,0.54)。命令区敲铃、撤销、重试的中心约为 (0.50,0.20)、(0.50,0.58)、(0.50,0.86)。

## 运行和对照

在[准备好宿主](../../tools/three/native/README.md#开始)后，从 Tide3D 根目录运行以下命令。

```sh
cargo tide play examples/bellbee/main.ts --platform web
cargo tide play examples/bellbee/main.ts --platform macos
node tools/three/reference/bellbee.mjs all
```

[双端检查脚本](../../tools/three/reference/bellbee.mjs)使用另一条可行路线，核对同一状态下每朵花的开合、敲铃范围、剩余次数与撤销重开。上表攻略也已在普通 Web 版独立试玩。详见[验收记录](../../docs/alpha-2-systems.zh-CN.md)。
