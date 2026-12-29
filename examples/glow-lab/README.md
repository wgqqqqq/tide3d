# 灯影水门 · Torii

场景由程序化木栈桥、灯笼、山脊与天空构成。屏幕按键和键盘均可操作。[环境搭建](shrine.ts)使用普通 three.js 对象，[入口](main.ts)只需设置 `SkyDome`、场景雾与 `game.postProcess`。参见[渲染文档](../../packages/engine/RENDERING.md)。

| 按键 | 观察重点 |
| --- | --- |
| T | 循环切换关闭、ACES 1.00、0.55 和 1.50。也可以点击上方的曝光按钮，观察灯芯与光晕的亮度差异 |
| B | 开关泛光。比较门下灯笼与夕阳边缘，面板文字始终清晰 |
| F | 开关指数雾。观察远山层次及近处灯笼 |
| N | 日落和午夜之间切换，更新同一张渐变图与雾色 |
| 空格 | 切换扩散半径，默认 1.35，宽半径 2.5 |
| C | 移到侧面观察栈桥，天空仍跟随相机 |

在仓库根目录运行以下命令。

```sh
cargo tide play examples/glow-lab/main.ts --platform web
cargo tide play examples/glow-lab/main.ts --platform macos
node tools/three/reference/glow-lab.mjs all
node tools/three/reference/hdr-output.mjs all
```

[检查脚本](../../tools/three/reference/glow-lab.mjs)在测试包记录连续十三个状态的截图和实际提交的渲染目标。启用时依次进入完整相机目标、三个低分辨率步骤与最终画布，关闭时仅有画布。首尾状态应一致。[色块对照](../../tools/three/reference/hdr-output.mjs)单独比较原版 three.js 的输出曲线。图像中的水面反光为预先布置的色条，未使用反射探针或光线追踪。
