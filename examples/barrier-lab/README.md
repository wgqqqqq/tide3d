# 双桥邮差 · Twin Tide

两座桥连接河口小岛。北桥的闸门使用[天穹突袭的静态 GLB](../skybreak/kit.glb) 里的 `Buttress`，南桥闸门用几何体搭建。两者通过同一个 [`level.barrier`](../../packages/engine/SCENES.md) 接口控制碰撞和[寻路](../../packages/engine/NAVIGATION.md)。

在仓库根目录运行 `cargo tide play examples/barrier-lab/main.ts --platform web`。macOS 使用 `--platform macos`。可点击屏幕底部的按钮，也可用键盘。

| 按键 | 操作 |
| --- | --- |
| A / B | 开关北桥或南桥的闸门。信使正经过时无法关闸 |
| U | 卸载北闸或重新挂载，保留上次开关状态 |
| 空格 | 信使从西岸重新出发送件 |
| R | 回到起点，北闸关闭、南闸开放 |

试试先按 B 封住南桥，再按空格。两桥都被封住，信使等待。按 U 卸载北闸，信使会走 10 格的直路。按 R 复位后按空格，观察信使沿 16 格路线绕过南桥。屏幕上的点线显示起点到终点的通路。

[入口](main.ts)负责门、输入和派件，[场景](estuary.ts)负责外观。信使用 `GridNavigator` 沿格点移动。验收脚本另用 Rust 物理查询核对两处碰撞体。运行 `node tools/three/reference/barrier-lab.mjs all` 检查 11 个状态，覆盖两次卸载重挂、阻挡与恢复、绕行到达和复位。
