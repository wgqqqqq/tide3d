# 松岛营地

两个岛分别预取和挂载一个 GLB 地标。松岛可以放置一间小屋。选中地块时显示模型预览，按键和屏幕按钮均可用。

| 键盘 | 行为 |
| --- | --- |
| E | 旋转 90° |
| 空格 | 花 3 木材建造并自动保存。再次放置会提示占地冲突 |
| J / H | 让建筑受损或修复并自动保存，缩放小屋外观 |
| N | 前往冰岛或返回。建筑卸载时保留记录，返回时恢复模型与碰撞体 |
| X | 拆除并返还木材 |
| L | 从最近一次建造的快照恢复保存的朝向、耐久和木材数量 |

[建造与流送 API](../../packages/engine/BUILDING.md) · [入口](main.ts)

`cargo tide play examples/frontier-lab/main.ts --platform web` 或 `--platform macos`。用 `node tools/three/reference/frontier-lab.mjs all` 验证十二个状态，包括实际的 Rust 碰撞范围、耐久、重挂后的模型比例、导航封路和绕行。示例的两个程序化地形保留在内存中。地标和建筑由各自的加载与卸载逻辑控制。L 读取本轮游戏内捕获的快照。
