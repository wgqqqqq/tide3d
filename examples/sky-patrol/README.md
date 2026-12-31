# 南港夜航

驾驶夜鹭 07 在 90 秒内收齐 8 枚信标。按 Enter 起飞，A / D 转向，W / S 升降，空格加速，R 重开。也可使用方向键或画面上的按钮。第一枚信标在正前方，拿到后向左上方转弯，避开货柜。第三次撞击结束本局。

## 这次独立创作试验

OpenBitFun 2.0.0-preview.2 经 ACP 选择 DeepSeek 配置 deepseek-flash-2。独立工作区提供 Tide3D 文档、类型与港城资产库，没有提供赛车游戏或飞行游戏模板。任务从空游戏目录开始，要求创作有胜负和重开的夜港飞行游戏，建议复用港城资产。首次会话在 900 秒时超时，已生成完整的三个 TS 文件。初版可以通关，直飞撞船后因持续音效频率低于 20 Hz 抛错。给出复现方法和错误位置后，同一模型在第二次调用修正了 updateHum。三个 TS 文件保留模型输出。离线包装、验证输入、回放脚本和本文档由验收方补充。

| 文件 | 用途 |
| --- | --- |
| [flight.ts](flight.ts) | 飞行规则、碰撞、信标与评分 |
| [world.ts](world.ts) | 飞行器、灯光、港区和场景动画 |
| [main.ts](main.ts) | 入口、输入、镜头、音效与游戏界面 |

复用了[港城资产库](../harbor-kit/README.md)中的 10 类资产。使用开发工作区 bcfe461 及本地港城示例，未测试之后合入的 Forge。Alpha-3 创作体验样本，未改变 RFC 或引擎。障碍使用手填的简化范围，船只和货柜有些空隙不能穿行。自动回放仅证明有路可通，未衡量新手难度和设备帧率。

## 复跑

在仓库根目录按[宿主说明](../../tools/three/native/README.md)准备依赖。以下两次逻辑检查在 final.components 的 night-patrol 下应分别看到 won、8 枚、0 次碰撞和 lost、1 枚、3 次碰撞。浏览器回放使用键盘操作和鼠标重开，截图保存在 target/sky-patrol。macOS 命令仅检查窗口启动与绘制。

```sh
node tools/three/sdk-usage.mjs sky-patrol
cargo tide simulate --entry examples/sky-patrol/main.ts --input examples/sky-patrol/win.json --ticks 1210 --headless --json
cargo tide simulate --entry examples/sky-patrol/main.ts --input examples/sky-patrol/crash.json --ticks 1210 --headless --json
TIDE_FRAME_LIMIT=8 cargo tide play examples/sky-patrol/main.ts --platform macos
node examples/sky-patrol/pack.mjs
node examples/sky-patrol/replay.mjs
```
