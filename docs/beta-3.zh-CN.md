# 万人港城 · 触控与视听

## Beta-3.1 · 纯触控

[游戏](../examples/tide-harbor/main.ts)和[面板](../examples/tide-harbor/panel.ts)共用引擎的输入队列。左下方向键支持按住。轻点车身优先用射线直击，手指遮住小目标时，在视高 4% 内对最近的可见候选中心再投射一次。卡片和面板区域不会透传选车。用 `SCAN` 查附近车辆，`TRACK` / `KEEPER` 切换跟车和回到守灯人，`OIL` 重选油单。右下三键各自切换所选路线、中央桥和五桥路权，另有近战和点灯。右上显示血量、警报、存档和重开。胜负后只显示再玩按钮。

本轮修复两个原生输入问题，游戏代码没有按操作系统分支。

- 只有面板的应用，未被按钮认领的触点从 [controls.js](../packages/engine/controls.js) 经 [host.js](../packages/native-js/src/host.js) 传给场景。首次触摸确定归属，滑过面板不改变归属，取消、抬手和重复按下分别验证。保留已有手势适配器的返回约定，仅显式返回 `false` 时转交窗口。
- winit 0.30.13 的 iOS `window.rs::inner_size` 返回安全区，`view.rs::handle_touches` 使用 `locationInView(None)` 的整窗触点。原来横屏点存档会触发重开。[移动宿主](../examples/mobile/src/host.rs)按 `outer_size` 统一 Metal 视图和触点。iPhone 17 Pro 模拟器此处由 2250×1146 改为 2622×1206。早期不同分辨率的性能记录不能直接比较。

### 重跑

使用可清除测试进度的模拟器。脚本会重新打包安装 `dev.tide3d.game` 并通过界面重开、保存港城进度。iOS 需要 Xcode 与 Ruby 的 `xcodeproj`，Android 需要已启动的 arm64 模拟器和 SDK，Web 需要支持 WebGPU 的 Chrome 和 Playwright。见[移动构建说明](mobile.md)。

```sh
node --test packages/engine/controls.test.mjs packages/engine/ui.test.mjs
node tools/three/reference/beta3-harbor-touch.mjs web
SIM="$SIM" node tools/three/reference/beta3-harbor-touch.mjs ios
ANDROID_SERIAL=emulator-5582 node tools/three/reference/beta3-harbor-touch.mjs android
```

[验收脚本](../tools/three/reference/beta3-harbor-touch.mjs)只向成品界面发送触摸，读取游戏正常写出的存档、宿主采样和截图。Web 用可信触摸和长按，记录按键次数。iOS 用独立的 XCUITest 测试宿主，Android 用 `adb shell input tap/swipe`，两者都没有键盘步骤。三端都没有注入模拟步、按键动作或改写状态。测试以实际视口计算点击位置，先直接点车、追踪、封桥、解封、扫描和单独改道，再重开到中央路口防守，向东移动，验证提前点灯失败、实际油单签收后成功。点再玩后不再防守，检查败局。胜负分别按标题和再玩按钮两个区域的像素判定，另人工查看截图。

### 本机交互结果

Apple M4，三端包 SHA-256 均为 `fb6e6fc352e651ae3de58301025e24b7ddce5e35b830ad5984a381268a7c9e50`。下表为 Beta-3.1 画面调整前的独立交互记录。触摸按墙钟发送，实际选车和击退步允许随运行时间变化。

| 宿主 | 视口 | 触摸序列数 | 场景实点车辆 | 击退步 | 已签收时检查步 | 结果 |
| --- | --- | ---: | --- | ---: | ---: | --- |
| Chrome WebGPU | 960×600 | 33 | veh-0098 | 644 | 1343 | 胜、负，键盘事件 0 |
| iPhone 17 Pro / iOS 26.3 Simulator | 2622×1206 | 31 | veh-0420 | 753 | 1364 | 胜、负 |
| Android Emulator / Vulkan GFXStream | 2400×1080 | 29 | veh-0098 | 704 | 1347 | 胜、负 |

报告和截图在 `target/beta-3/touch/{ios,android,web}`。模拟器有触摸送达与实际显示证据，不能代替物理设备上的操作手感、扬声器或持续性能测试。[逻辑与离屏验收](beta-2.zh-CN.md)另列。
