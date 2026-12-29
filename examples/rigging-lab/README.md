# Dynamo · 飞行员操作台

左右腕各有一枚光环，两侧的仪表分别读取独立动作层的进度。紫色菱形是右手的世界目标。飞行员模型与 [Motion Lab](../motion-lab/README.md) 共用同一份 [GLB](../skybreak/aviator.glb)，另有一份隐藏的对照骨架只播放基础循环。

| 按键 | 观察重点 |
| --- | --- |
| 空格 | 左右手动作同时开始。角色右手对应画面左侧的橙色表，先结束；另一侧青色表会继续。顶部数字是各层触发标记的次数 |
| E | 启用或停用右手两段式 IK。开启后腕部跟随紫色目标，覆盖动画里该手臂的朝向 |
| F | 在近处与远处之间切换。目标太远时显示 LIMIT，手臂伸直到极限，保持骨长 |
| C | 切换跑步与待机。移动时仍能接近目标，未受影响的关节保留原动作 |

也可以点击下方按钮。见 [TS 入口](main.ts)、[动画 API](../../packages/engine/ANIMATION.md) 与[素材署名](CREDITS.md)。

在仓库根目录执行以下命令。

```sh
cargo tide play examples/rigging-lab/main.ts --platform web
cargo tide play examples/rigging-lab/main.ts --platform macos
node tools/three/reference/rigging-lab.mjs all
```

最后一条命令按真实输入验证同步启动、各层独立结束和近距、跑动、远距、释放等八个检查点。检测腕部与目标的世界距离，比较角色与对照组的局部关节角差。上半身动作和 IK 不应改变腿部姿态。记录放在 target/rigging-lab-check 目录。
