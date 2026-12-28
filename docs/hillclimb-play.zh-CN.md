# Alpha-2 · Hillclimb 单人计时赛

[研发计划](engine-plan.zh-CN.md) · [原作接入与依赖](../tools/three/reference/hill.md) · [共享 TS 入口](../tools/three/reference/hill-game.ts) · [SDK](../packages/engine/README.md)

## 启动

从仓库根目录运行。需要可信的 [Hillclimb 固定版本](https://github.com/flawnull/hillclimb/tree/d96aff341aef9ce7e31f3fe7f741f42d114af35a) 的干净本地 Git 工作树，包含原作 `src/game` 等模块。three.js r188 本地工作树和构建工具见[原生宿主](../tools/three/native/README.md)。测试目录不发布第三方游戏脚本。无需启动 Next.js 或在线服务。

```sh
npm ci --prefix tools/three/native
node tools/three/build.mjs
export TIDE_HILL_DIR=../hillclimb
PORT=47835 node tools/three/reference/hill-play.mjs web
# 另一个终端可直接传入工作树路径
node tools/three/reference/hill-play.mjs macos ../hillclimb
```

Web 打开终端打印的环回地址，使用支持 WebGPU 的浏览器。固定端口可复用同一来源的浏览器存档。macOS 使用 QuickJS、wgpu、Metal 和原生窗口，默认存档在 `target/reference/hill/play/saves`。可用 `TIDE_SAVE_DIR` 指定独立目录。两端都支持鼠标菜单和键盘控制。

| 操作 | 输入 |
| --- | --- |
| 开赛、继续、结算后再来 | Enter 或界面主按钮 |
| 加速、制动、转向 | 方向键或 WASD |
| 手刹 | 空格 |
| 暂停与继续 | P 或暂停按钮。失焦暂停，恢复焦点后手动继续 |
| 重新发车 | R 或暂停、结算页重开按钮 |
| 返回菜单 | 暂停和结算页的 Menu 或退格键 |
| 静音 | M 或扬声器按钮 |

## 复用范围

Borbera Sprint 使用默认 Weiss-Blau 3.0 Coupé。保留上游赛道、车辆、输入、碰撞、计时、回放记录、相机、场景和终点回调。按原作顺序通过四个检查点，最后一个触发结算。重开复用同一赛道，清空本轮计时、罚时、车辆输入和检查点。个人最佳成绩按赛道和车辆分别保留。

- 游戏工作树零写入。[构建适配](../tools/three/reference/hill-play.mjs)解析模块并在打包时挂接一处[地形索引](native-point-index.zh-CN.md)，Web 使用原算法，原生使用 Rust。共享入口访问固定版本的渲染器实例，在其相机和场景上合成界面。升级上游需核查该访问和索引挂接。
- [界面](../tools/three/reference/race-ui.js)使用 Tide3D 的 GamePanel 绘制加载路线、开赛、倒计时、速度、档位、转速、分段、计时、罚时、小地图、暂停和成绩。原作网页的 React 页面、调校、车库、其他赛道和联网排行榜未接入此入口。
- [声音](../tools/three/reference/race-audio.js)复用原作事件。Web 运行原作 Web Audio 合成器。原生通过 GameAudio 和 Rust 工作线程近似合成随转速、油门与滑移变化的声音。静音、暂停与失焦需立即停止持续音。信号测量和写设备成功不能证明用户扬声器的实际听感。
- 载入使用原作异步构建。相机与 HUD 持续刷新，暂停期间不推进物理。WebGPU 等待已提交工作时仅保留通知状态，避免异步预热借用整个渲染器阻止加载画面刷新。

## 验收一整局

以下为有明确目的的交互测试，日常改动可按范围选跑。可先通过任一正式入口人工驾驶，核对方向、手刹、暂停、静音和重开。自动检查使用独立打包的[输入驱动](../tools/three/reference/race-drive.js)和[流程测试](../tools/three/reference/race-tour.js)。只按道路和车况生成按键边沿，车辆由原作固定步模拟推进。没有定位到终点、写入成绩或替换计时器。测试不写玩家的最佳成绩。

```sh
export TIDE_HILL_DIR=../hillclimb
node --test tools/three/reference/race-drive.test.mjs
node tools/three/reference/race-audio-check.mjs "$TIDE_HILL_DIR"
node tools/three/reference/verify-hill-play.mjs web "$TIDE_HILL_DIR"
node tools/three/reference/verify-hill-play.mjs macos "$TIDE_HILL_DIR"
```

默认按真实帧间隔推进。Web 使用 Playwright 操作界面并通过游戏的键盘监听器驾驶。macOS 从桌面宿主的 JS 事件入口注入按键、指针和失焦。窗口可见时，验证程序在呈现前从窗口表面读取带 HUD 的画面。窗口被遮挡时，只有设置了 `TIDE_VIEW_RECORD` 的验证程序继续绘制到同尺寸的 Metal 纹理。每张画面的 `surface` 字段标记是否读自窗口，`offscreenFrames` 记录累计离屏帧数。正式入口不自动恢复驾驶。每组保留十四个阶段和 `verified.json`，目录在 `target/reference/hill/verification`。最后再加 `fast` 可将多个固定步合并到较少的画面中进行快速检查。快速模式的等待时间和音频事件密度不代表正常驾驶。

### 本轮实测

两个正式入口生成的游戏脚本逐字节相同。验证包单独加入输入驱动，两端使用同一份验证脚本。Hillclimb 工作树改动 0 行，构建工具挂接 1 处地形索引。Tide3D 侧有 308 行 TS 入口、335 行比赛界面与 161 行声音适配，另有构建和验证工具。不能由上游零改动推断移植零成本。

| 实时检查 | Web · Chrome 159 / WebGPU | macOS · Apple M4 / QuickJS / Metal |
| --- | --- | --- |
| 画面来源 | 1280 × 800 浏览器截图 | 1920 × 1200，窗口被遮挡，14 个节点均取自离屏纹理 |
| 暂停前、暂停中、继续首帧的比赛步数 | 134 / 134 / 134 | 133 / 133 / 133 |
| 四个检查点累计秒数 | 57.933、97.800、157.450、202.650 | 57.933、97.800、157.450、202.650 |
| 比赛步数、原作输入校验值 | 12,159、7884057 | 12,159、7884057 |
| 罚时、重生、触发终点 | 0 秒、0 次、1 次 | 0 秒、0 次、1 次 |
| 重开与返回菜单 | 清零分段，保留 202.650 秒 | 清零分段，保留 202.650 秒 |

两端各记录 30 次声音事件，包括 22 次换挡和 1 次终点提示。单独测量 Web Audio 信号，驾驶、暂停、继续、静音的 RMS 依次为 0.291、0、0.333、0。原生端结算时累计写入 9,878,078 个非静音音频帧，记录到 0 次设备写入失败。

另一次 macOS 窗口快速回放从实际窗口表面读回了 14 个节点，包括终点、重开与菜单。那轮在流程结束时早于额外设置的帧数上限退出，宿主报告未到上限，仅作为画面补充。以上验证由脚本驾驶，未做全程人工驾驶和扬声器听感评估。比赛计时相同不能推导出渲染速度相同。
