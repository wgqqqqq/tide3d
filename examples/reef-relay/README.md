# 珊瑚中继站 · Reef Relay

驾驶黄色潜艇，按左下、左上、右上、右下的顺序激活四座信标。金色环是目标，薄荷绿表示已连通。第二座信标会解除闸门的碰撞体。进度按信标保存，重启后从最近的信标继续，通关后可重新开始。

- 方向键或 WASD 驾驶，E 或空格确认。也可以在左半屏按住拖动，右半屏轻触交互。
- 点击底部黄色按钮可以开始、发射声呐、继续或重开。命中按钮时，不向驾驶控件重复派发交互。
- [main.ts](main.ts) 组织关卡、输入、物理、面板、存档和模型加载。[reef.ts](reef.ts) 创建珊瑚、信标、闸门和潜艇。模型来自仓库的[带贴图小丑鱼](../data/reef.glb)，含内嵌 PNG 和 `Swim` 骨骼动画。

## 运行

按[游戏宿主准备说明](../../docs/gameplay-foundations.zh-CN.md)安装工具链，以下命令从仓库根目录执行。

```sh
cargo tide play examples/reef-relay/main.ts --platform web
cargo tide play examples/reef-relay/main.ts --platform macos
node tools/three/native/game.mjs build examples/reef-relay/main.ts --platform ios
node tools/three/native/game.mjs build examples/reef-relay/main.ts --platform android
```

后两条生成模拟器应用。使用独立测试设备与干净存档，避免覆盖其他示例的 `dev.tide3d.game`。构建不会启动设备。

## 验证

```sh
node tools/three/build.mjs
cargo build --release --locked -p tide3d-js --bin tide-view
TIDE_OVERLAY_GPU=1 node --test tools/three/native/overlay.test.mjs
node tools/three/reference/reef-relay.mjs all
```

第一项原生窗口测试在 24 个静态网格上依次挂 0、1、4、0 个面板，每个状态 5 帧，持续改变面板像素。首帧后要求原生矩阵扫描和回退为零、保留至少 24 个节点、场景提取执行一次且跳过未变化批次。

第二项在 `target/reef-check/run-*/` 生成原始包与验证包的哈希、逐步状态和画面。验证包在入口末尾附加观察与输入脚本，不改写关卡状态。Web 使用方向键和浏览器触摸，macOS 经宿主触摸入口拖动和点击。每端 13 个检查点，开闸后重新加载页面或重启进程。检查 GPU 蒙皮、两个面板、按钮触发次数、开闸、恢复、通关和重开。测试期间保持原生窗口焦点。

检查首个模拟步前的模型准备和自定义状态时，可以运行下列命令。将输出中的 `runId` 用于 `inspect`，检查 `components.dive.ready` 为 `true`，并核对场景树中出现蒙皮网格。

```sh
cargo tide simulate --entry examples/reef-relay/main.ts --host macos --ticks 90 --headless --json
cargo tide simulate --entry examples/reef-relay/main.ts --host web --ticks 90 --json
cargo tide inspect scene --run <runId> --tick 0 --json
```

驱动仅等待入口构造期间发起的 GLB 解析。后续游戏逻辑触发的加载、定时器与任意异步操作仍由游戏负责。

移动端用未注入的游戏包按上述路线操作。分别记录开始、第一座信标、开闸、杀进程再启动、第三座信标、通关和重开七张画面。读档时确认两个亮格且红色闸门消失，重开后确认亮格清空且闸门恢复。另记构建哈希、设备、系统、分辨率、首次反馈时间和内存采样范围。模拟器和物理手机分别报告。

本例使用正交视角、轴对齐盒碰撞和平面驾驶。它检验通用引擎能力跨品类复用，未覆盖坡面、浮力、复杂 PBR 贴图和采样音频。
