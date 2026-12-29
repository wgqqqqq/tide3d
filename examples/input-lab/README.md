# Input Lab · 陀螺仪控制台

四个独立面板贴在视口四角。陀螺仪显示移动方向、拖动角度和按住状态，右上角记录脉冲输入。运行同一份 [TS 示例](main.ts)，无需素材或网络。

```sh
cargo tide play examples/input-lab/main.ts --platform web
cargo tide play examples/input-lab/main.ts --platform macos
```

- WASD、方向键或左半屏单指拖动移动陀螺仪。松开回中，左下方的方块指示方向。
- 按住鼠标主键拖动或右半屏单指拖动改变角度。松开保留角度。
- 按住空格或右下角 PULSE，指示环变为橙色，转子加速。拖出按钮仍保持按住，松开恢复。两个来源同时按下只记一次 DOWN，最后一个来源松开才记 UP。
- 试着在按住时切到别的窗口。宿主发出失焦通知后，移动归零，按住的动作取消。CANCEL 是 UP 中由中断产生的次数。恢复后重新按下才能激活。

[面板布局和输入规则](../../packages/engine/CONTROLS.md)说明了如何从视口宽度推算面板高度，如何读取命中区域。这里的边距由示例指定。它没有读取手机系统安全区域。

```sh
node tools/three/reference/input-lab.mjs all
```

这条命令从测试包注入按键、归一化触点和失焦事件，在 Web 与 macOS 窗口分别采集九个检查点。除面板尺寸和边距外，还检查脉冲计数、滑出后保持、两次取消、重按与释放。真实系统切窗、真机输入和不同屏幕比例需另验。
