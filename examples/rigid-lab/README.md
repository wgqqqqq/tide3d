# Impulse · 冲量试验台

按空格发射，C 在三种模式间循环，R 复位。下方面板支持点击。每次发射都先把货箱移回初始位置，然后向 X 正方向施加 6 单位的冲量。

| 模式 | 预期现象 |
| --- | --- |
| SLIDE | 薄荷色 1 kg 的速度是黄色 2 kg 的两倍，撞上右侧挡板后以 85% 速度反弹。粉色同为 1 kg，摩擦系数 0.7，滑行约 1.38 米后停下 |
| FILTER | 挡板只允许第 31 层的黄色箱子穿过，其他两只箱子停在挡板前 |
| BANK | 箱子在 45° 斜挡板前转向，沿 Z 正方向滑到金色目标停下。箱子保持轴对齐，挡板用固定偏航角参与实际接触 |

[玩法和物理调用](main.ts) · [几何与挡板](table.ts) · [公开 API 与范围](../../packages/engine/PHYSICS.md)

```sh
cargo tide play examples/rigid-lab/main.ts --platform web
cargo tide play examples/rigid-lab/main.ts --platform macos
node tools/three/reference/rigid-lab.mjs all
```

最后一条命令在两个宿主中依次核对质量与速度、摩擦停点、反弹速度、分层过滤和斜挡板转向。截图所在步受帧调度影响，断言按出现的状态判断。速度和位置均从物理快照读取。
