# Prism Tide · 棱潮

一个只用代码生成的动态光雕。16 圈共 1,024 片独立叶片共享几何体和六种材质。每一片都有独立的位置与旋转，按空格切换波浪方向。

```bash
cargo tide simulate --entry examples/prism-tide/main.ts --input examples/prism-tide/wave.json --ticks 96 --headless --json
```

[主入口](main.ts) 使用 `SceneBehavior.transform`，在[场景文件](installation.ts)里能并排看到普通 three.js 属性更新和行为图表达式。两者都从绝对模拟步计算姿态。文档中的[无头对照](../../docs/alpha-2-rendering-68.zh-CN.md)使用相同的 96 步输入，第 65 步反转。第 96 步应回到第 32 步的相位。
