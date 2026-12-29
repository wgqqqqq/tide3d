# Alpha-2 第七轮 · 天穹突袭验收

本文记录版本 `c4c495c`。当前示例已扩展，复跑请看[第八轮验收](alpha-2-skybreak-2.zh-CN.md)。

本轮按[正式研发计划](engine-plan.zh-CN.md)完成了[第三人称动作关卡](../examples/skybreak/README.md)。一份 TS 在浏览器和 macOS 原生窗口完成整局。**物理手机实玩仍待验收。**

## 四条任务的结论

| 方向 | 交付范围 | 当前边界 |
| --- | --- | --- |
| 通用角色物理 | [Rapier3D 胶囊控制器与对照](rapier-evaluation.zh-CN.md)，支持四向坡、台阶、地面检测、跳跃、平移平台。脚本按固定步提交，Rust 返回支撑句柄 | 保留原动态箱体。未实现旋转平台、角色互推、双向推箱和任意网格地形 |
| 输入与生命周期 | [按键、多指、按住、取消和失焦](../packages/engine/CONTROLS.md)。关卡统一解绑输入、销毁面板、停止自己的 WAV | 布尔动作回放不包含相机拖动。桌面与浏览器输入验证无法覆盖手机实际触控、系统打断及音频设备切换 |
| 真实资产与渲染 | [角色来源](../examples/skybreak/CREDITS.md)，8,943 顶点、12,244 三角形、19 关节、四个动画、三张内嵌 PNG。支持 GPU 蒙皮、阴影和[等距柱状环境图](../packages/three/PBR.md) | 行走重定时，待机、跳跃和攻击是基于同一骨架制作的短动作。环境图为低分辨率 RGBA8，预过滤光照采用近似。未覆盖浮点 HDR 或生产级动作资产库 |
| 手机产品验收 | iOS 及 Android arm64 构建、校验和、[交互包采集器](../tools/three/native/game-device.mjs)，模拟器验证首帧与切后台恢复 | 配对的 iPhone 17 状态为 unavailable，ADB 没有连接的手机。真机多指、功耗、长时稳定性和手感未验收 |

## 可复核结果

普通游戏脚本的 SHA-256 为 `02f38d2b2532a6c3b46ec5fee3bb5b101858a0ff1752043736ad0690ce5649ff`。Web、macOS、iPhone 模拟器、iPhone 设备包和 Android 设备包中的脚本相同。原生宿主、图形后端与编译目标各自独立。测试辅助脚本只附加到回放包，报告分列普通包和回放包的摘要。

| 入口 | 实际运行范围 |
| --- | --- |
| Chrome / WebGPU，1280 × 800 | 回放 12 个检查点通过。另用普通包在浏览器模拟触摸，同时移动、长按攻击、点击跳跃，三架全部击落，通关写入最佳成绩，点击重开 |
| macOS / Apple M4 / Metal，1920 × 1200 | QuickJS 原生窗口回放同样 12 个检查点通过，音频混音器产生非静音帧。普通包单独启动，起点画面 25 次绘制、618 个实例 |
| iOS 26.3 / iPhone 17 模拟器 / Metal，2250 × 1146 | 普通游戏脚本与开启采样的移动宿主。展示开局，切到系统设置再回来。相同进程和启动时间，失焦计数从 0 到 1，继续提交画面。未实玩整局 |
| iOS / Android 真机 | 生成待签名 iOS 应用和 Android 开发 APK。均通过清单、脚本及许可检查，未安装到物理设备 |

[动作回放](../tools/three/reference/skybreak.mjs)依次覆盖模型和贴图就绪、按住射击并转镜头、复位并击落首个目标、上坡、乘渡台、抵岸、跳障、清完敌人、进门、重开、跌落、再次重开。检查角色四种动作、接地、支撑、生命和成绩。两端截屏触发时刻随呈现节奏变化，通关时间不用于比较渲染吞吐量。另回归[荷塘跳跳鸭](../tools/three/reference/puddle-pilot.mjs)和[珊瑚中继站](../tools/three/reference/reef-relay.mjs)，每端分别通过 16 与 13 个检查点。

[材质对照](../tools/three/reference/skybreak-materials.mjs)在 macOS 离屏固定同一姿势，前后各渲染一份独立骨骼，分辨率 640 × 400。与完整画面逐像素对比，去掉法线图改变 37,395 个像素，同时去掉金属度与粗糙度图改变 55,069 个像素，关闭环境光改变 55,064 个像素。这项测试确认材质通道对最终画面有影响，不能判定与其他引擎的画质一致性。

macOS 起点的单次 120 帧短采样为 105.9 FPS，P50 9.24 ms，P95 13.49 ms，P99 16.27 ms。它记录宿主帧间隔，包含调度等待。模拟器第 151 次提交时常驻内存约 211 MiB，宿主创建会话到首次调用 present 约 4.77 秒。首次实际触摸时间为空。以上记录均不能推断真机性能或首次可操作时间。

## 本地复跑

按[环境说明](../tools/three/native/README.md)准备 pinned three.js、Rust、Wasm、浏览器和平台工具。浏览器测试需 Playwright 和 WebGPU，macOS 测试需图形桌面。启动各平台只更换宿主参数。入口目录的 `CREDITS.md` 会随 three.js 许可一起进入构建包。

```sh
cargo tide build --platform web examples/skybreak/main.ts
cargo tide build --platform macos examples/skybreak/main.ts
cargo build --locked --release -p tide3d-js --bin tide-js --bin tide-view
npm test --prefix packages/engine
node tools/three/reference/skybreak.mjs all
node tools/three/reference/skybreak-materials.mjs
node tools/three/reference/puddle-pilot.mjs all
node tools/three/reference/reef-relay.mjs all
cargo tide verify alpha-1
```

## 手机实玩步骤

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
export PATH="$HOME/Library/Android/sdk/platform-tools:$PATH"
export TIDE_GAME_SAMPLE=1
cargo tide build --platform android --device examples/skybreak/main.ts
cargo tide build --platform ios --device examples/skybreak/main.ts
node tools/compare/devices.mjs list
```

1. 使用专用测试设备。包名 `dev.tide3d.game` 与其他开发样例共用，先确认实际目标与已有应用。Android 包为 `target/mobile/TideGame-debug.apk`。iOS 需为 `target/mobile/device/TideGame.app` 配置匹配的开发签名和描述文件。安装到选中的设备后暂不启动。若变更 iOS 包名，采集工具中的容器标识也必须匹配。
2. 确保设备与电脑时钟同步。在启动前记下 `since=$(node -p 'Date.now()')`，再在设备上启动。观察首次能看到角色和控制按钮的时间。连按与拖动、多指协同射击、失焦释放、音效恢复、两次重开和重启后成绩都需要实测。
3. 按实际平台填入 `platform` 和清单中的 `id`，用下列命令读取本地记录。保存开局、战斗、通关及恢复截图。测试记录只保留汇总，不写入手指坐标或存档。

```sh
node tools/three/native/game-device.mjs "$platform" "$id" target/games/skybreak-*/game.js "$since"
```

采集器默认拒绝模拟器，单独验证模拟器可加 `--simulator`。它校验构建摘要、会话时间和进程内存，仅从已运行的应用读取。开启采样时，宿主在首帧、第 151 帧、每 600 帧、触摸并发峰值上升和失焦后首次呈现时原子更新记录。`firstTouchPresentMs` 包含玩家等待，仅说明首次触摸送达后的呈现调用时刻。`blurCount` 记录失焦后恢复出帧，单独检查不能证明用户完成任务。默认构建不启用采样。
