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
node tools/three/reference/beta3-harbor-touch.mjs check
```

[验收脚本](../tools/three/reference/beta3-harbor-touch.mjs)只向成品界面发送触摸，读取游戏正常写出的存档、宿主采样和截图。Web 用可信触摸和长按，记录按键次数。iOS 用独立的 XCUITest 测试宿主，Android 用 `adb shell input tap/swipe`，两者都没有键盘步骤。三端都没有注入模拟步、按键动作或改写状态。测试以实际视口计算点击位置，先直接点车、追踪、封桥、解封、扫描和单独改道，再重开到中央路口防守，向东移动，验证提前点灯失败、实际油单签收后成功。点再玩后不再防守，检查败局。胜负分别按标题和再玩按钮两个区域的像素判定，另人工查看截图。

### 本机交互结果

Apple M4，三端包 SHA-256 均为 `fb6e6fc352e651ae3de58301025e24b7ddce5e35b830ad5984a381268a7c9e50`。下表为 Beta-3.1 画面调整前的独立交互记录。触摸按墙钟发送，实际选车和击退步允许随运行时间变化。

| 宿主 | 视口 | 触摸序列数 | 场景实点车辆 | 击退步 | 已签收时检查步 | 结果 |
| --- | --- | ---: | --- | ---: | ---: | --- |
| Chrome WebGPU | 960×600 | 33 | veh-0098 | 644 | 1343 | 胜、负，键盘事件 0 |
| iPhone 17 Pro / iOS 26.3 Simulator | 2622×1206 | 31 | veh-0420 | 753 | 1364 | 胜、负 |
| Android Emulator / Vulkan GFXStream | 2400×1080 | 29 | veh-0098 | 704 | 1347 | 胜、负 |

报告和截图在 `target/beta-3/touch/{ios,android,web}`。最后一条命令重建当前脚本的摘要，拒绝混用旧版或未完成的报告。模拟器有触摸送达与实际显示证据，不能代替物理设备上的操作手感、扬声器或持续性能测试。[逻辑与离屏验收](beta-2.zh-CN.md)另列。

## Beta-3.2 · 黄昏港口

入口仍是 [main.ts](../examples/tide-harbor/main.ts)。按 `C` 或方向键中心的 `VIEW` 循环切换俯视、街景和码头全景。轨道切换按固定步平滑过渡，巡逻、袭击和交付在全景中继续推进。跟车期间也能移动守灯人。胜利时资源流送的中心回到灯塔，异步加载提交后才显示灯和光束。专门复现了跟随西岸货车、守灯人走到东岸点灯这一场景，胜利镜头和地标可在时钟冻结后就位。

- [天空](../examples/tide-harbor/sky.ts)和[海面](../examples/tide-harbor/dusk.ts)使用固定日落方向，按瑞利散射和前向米氏散射相函数预计算一张 768×384 天空图。三组时变法线扰动平面反射，反射分辨率为主场景的 45%。体积雾以主场景的 35% 分辨率积分 12 步，水道附近密度更高。主光阴影 1024²，关闭体积雾阴影。内部分辨率等比限制在 1280×800 以内。高光扩散、灯塔光束、色调映射走最后一遍合成，HUD 用宿主输出尺寸单独绘制。光束是胜利构图中的屏幕效果，天空没有实时昼夜变化。
- [建筑细节](../examples/tide-harbor/details.ts)随分区切换，窗带、亮窗、屋顶设备和墙面分层。桥下有实际水面，[码头](../examples/tide-harbor/quays.ts)有斑马线、路灯、信号架、货轮、吊车、浮标和小艇。外置 GLB 可用 `node examples/tide-harbor/build-harbor-assets.mjs` 重建。塔和炼油罐位于交接点旁，订单和点灯半径仍以路网节点为准。
- [车辆和人物](../examples/tide-harbor/actors.ts)朝局部 -Z，车灯和油罐跟随真实承运者。[行人步态](../examples/tide-harbor/stride.ts)用 UV 记录关节权重，依据世界位置计算步态，停步等候时腿和手臂保持姿态。正常图和 ID 图共享顶点位移，裁剪后按稳定实体 ID 着色。无人机旋翼、威胁标记和近战圈随固定步更新。
- [事件音效](../examples/tide-harbor/sounds.ts)是四段确定性合成的 16 kHz 单声道 PCM。新增封边响警报，成功击退有撞击声，灯油首次签收敲钟，点灯成功才播放燃起声。单测核对 WAV 大小、包络首尾、峰值和能量。双端脚本核对触发次数，含解封、远距离空挥、冷却、提前点灯、读档和终局反例。

### 模拟、遮挡和画面对照

[人行道](../examples/tide-harbor/world.ts)有 100 个节点、180 条双向边。9,520 人按长度分布在街道两侧和过街通道，最小间距 0.44 m，横向偏移 0.31 m。随机目的地概率 75%，其余在当前段往返。车道、480 张订单和过桥规则不变。人行道拓扑已更换，使用新存档槽 `tide-harbor.v4`，不覆盖旧槽。

```sh
node --test tools/three/reference/harbor-watch.test.mjs packages/three/node-surfaces.test.mjs packages/engine/cinematic.test.mjs
node tools/three/reference/beta2-flagship-harbor.mjs --logic
node tools/three/reference/beta2-flagship-harbor.mjs
node tools/three/reference/beta3-harbor-visual.mjs --profile
```

Apple M4，macOS 27.2.1，QuickJS/Metal 与 Chrome WebGPU。固定 60 Hz，640×400。第 720 步有 6,412 名行人移动，累计完成 550 段起讫行程，俯视窗口提交 979 人。窗口只影响提交。按[全遮挡测试](beta-2.zh-CN.md)连续运行 600 步，每 60 步取一帧，每个 ID 至少 4 像素，两端同为 519、527、529、528、528、532、545、542、540、540。最少 519，中位 530.5，最多 545。不能从这一数值推算屏幕刷新率或所有人的移动率。

[视觉对照](../tools/three/reference/beta3-harbor-visual.mjs)在构建时逐项改动测试副本，要求每个替换点唯一。两端均对比同一端正常图，核对 8 处世界状态和 5 帧截图。每像素任一 RGB 通道相差至少 8/255 才计为变化。

| 关闭项目 | 观察区域 | Metal 和 WebGPU 各自的变化像素数 |
| --- | --- | ---: |
| 海面反射 | 第 280 步，底部 120 行 | 50,768 |
| 波纹时间 | 第 280 步，底部 120 行 | 4,479 |
| 体积雾 | 第 280 步，整帧 | 142,799 |
| 摆臂和步态 | 第 200 步，整帧 ID 图 | 5,843 |

海面两个对照的顶部 180 行均无变化。所有对照的货单文本区域不变。分别检查两端俯视、街景、货轮、封桥、战斗、点灯和失败画面。报告和 PNG 在 `target/beta-3/visual` 与 `target/beta-2/tide-harbor`。这些检查可确认效果参与绘制，商业画质仍需独立试玩和盲评。

### 整帧开销

1. 为 9,520 人增加四肢后，俯视时全量提交开销上升。three.js r188 的 `src/math/Frustum.js::intersectsObject` 结合 `src/objects/InstancedMesh.js::computeBoundingSphere` 判断整批可见性。横跨全城的批次很难整体剔除。这里复用 [NetworkFlow](../packages/engine/network.js) 的绘制窗口和 [Rust 路网](../crates/tide3d-world/src/network.rs) 的 `poses_in`。每步按当前镜头、宽高比和水面镜像重算视锥四角与 -5 至 3 m 高度带的交点，外扩 2 m。任何视线触及地平线就回到全量提交。与强制全画对照，五帧逐像素相同。
2. 同一场景分别绘制颜色和雾深度时会重复提交几何。参考 r188 的 `src/nodes/display/PassNode.js` 深度纹理、`examples/jsm/postprocessing/BokehPass.js` 的额外深度遍和本仓库 [Bokeh 的合成布局](../packages/engine/composer.js)。[VolumetricFog](alpha-2-cinematic.zh-CN.md) 可显式开启 `packDepth`，仅在纯不透明场景、雾是首个效果、没有 SSR 管线及其他已注册深度读取方时复用颜色附件的透明度通道。低分辨率雾按最近像素采样深度，合成后恢复不透明。切换效果、额外读取方注册和失败重试有单测。单独深度与复用深度的码头帧平均绝对误差约 0.0011/255，单通道最大差 17/255。

以上改动复用 RFC 的 JS 场景、通用节点材质、相机合成和独立 Rust 路网。引擎未读取港城业务状态。通用节点路径支持无光照顶点位移，并在程序读取 UV0 且同时启用顶点色时保留两者。更换程序或几何布局时重建打包数据。

可选的 `--profile` 在图像对照之后另开进程，顺序为默认、全画、独立深度、独立深度、全画、默认。每轮第 2–93 步向东，第 100 步选车，160 个完整离屏帧，每帧一步。前 105 帧预热，后 55 帧无截图、无检查点。下表为上述 M4、同一画质、640×400、480 车和 9,520 人两次独立运行，时间单位 ms，每格按时间顺序列出两轮。队列时间从帧开始到队列完成，包含 CPU。未测屏幕呈现、GPU 硬件时间或功耗。

| 后端与设置 | 末帧绘制 / 三角形 | CPU P50 | CPU P95 | 队列 P50 | 队列 P95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Metal 默认 | 154 / 710,972 | 6.833 / 6.930 | 7.502 / 7.479 | 14.261 / 13.852 | 15.306 / 15.614 |
| Metal 全画行人 | 154 / 2,351,036 | 8.275 / 7.236 | 9.952 / 7.787 | 30.031 / 29.171 | 32.837 / 30.674 |
| Metal 独立深度 | 225 / 1,063,558 | 10.482 / 10.164 | 12.085 / 12.747 | 18.669 / 18.249 | 20.929 / 20.767 |
| WebGPU 默认 | 154 / 710,972 | 2.0 / 2.0 | 2.6 / 2.5 | 11.7 / 12.0 | 13.8 / 13.5 |
| WebGPU 全画行人 | 154 / 2,351,036 | 2.7 / 1.9 | 5.3 / 2.3 | 26.7 / 25.5 | 29.8 / 26.8 |
| WebGPU 独立深度 | 225 / 1,063,558 | 2.9 / 2.7 | 3.8 / 3.4 | 16.0 / 16.6 | 18.3 / 18.4 |

复用建筑构件后再次测量，两端默认配置的队列中位数都低于全画或独立深度。Web 端第一轮默认 CPU 中位数低于全画 0.7 ms，第二轮高于全画 0.1 ms。街景可见地平线，会恢复全画成本。这组短时离屏数据不能推断手机持续帧率。

### 交互复验

分离天空与人物材质后，Beta-3.2 的三端成品脚本 SHA-256 为 `4394078c8dfe3f2951107707cb3ce43f01cb08a0121a991a6da7ff137aa941c5`，纯触控完成两种结局。

[复用建筑构件](beta-4.zh-CN.md)后复跑逻辑、双端渲染和视效对照。败局重开后，原先在 50 个模拟步中只画两三帧，最终截图偶尔早于炼油厂 GLB 的异步挂载。现在每 5 步绘制一帧，保持重开时点和观察步不变，要求第 50 步确认西岸地标已挂载。新旧构件代码用相同采样间隔对比，158 张 Metal / WebGPU PNG 的文件摘要逐一一致。

下表为最新一次三端成品交互，脚本 SHA-256 均为 `beafa3a81d0c685fafabee685a15c9f1502a1e17ca37b67d1c63f68fd17bf29d`。离屏驱动另外包含固定种子和验收代码，其摘要不同。击退步读取存档的 `lastStrikeTick`，检查步为检测到已入库的存档时点。三端均先打赢，再重开挂机到失败。移动端触控与部分离屏功能复验同期运行，未用这轮数据比较性能。

| 宿主 | 视口 | 触摸序列数 | 直接选中 | 击退步 | 已签收时检查步 |
| --- | --- | ---: | --- | ---: | ---: |
| Chrome WebGPU | 960×600 | 29 | veh-0451 | 594 | 1,343 |
| iPhone 17 Pro / iOS 26.3 Simulator | 2622×1206 | 29 | veh-0338 | 773 | 1,394 |
| Android Emulator / Vulkan GFXStream | 2400×1080 | 41 | veh-0426 | 632 | 1,356 |

Chrome 记录到 29 次可信触摸、0 次按键。CDP 检出运行中的 Web Audio 上下文和 7 个音源节点。iOS、Android 只发送平台触控输入，核对会话脚本摘要、触点计数、存档和显示结果，未测量物理扬声器。
