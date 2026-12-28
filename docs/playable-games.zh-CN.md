# Alpha-2 · 从标题画面玩到结算

[研发计划](engine-plan.zh-CN.md) · [三类样例](external-games.zh-CN.md) · [共享游戏 API](../packages/engine/README.md) · [Hillclimb 计时赛](hillclimb-play.zh-CN.md)

## 玩一局

需要可信的本地 Git 工作树、[三维宿主和 WebGPU 工具链](../tools/three/native/README.md#开始)。从 Tide3D 仓库根目录运行。测试程序会执行外部代码，请只用已检查的版本。默认从同级目录找三套源码，可用 `THREE_DIR`、`TIDE_CITY_DIR`、`TIDE_OX_DIR` 指定。启动器检查 HEAD 和工作树，打包前后都不写入外部游戏仓库。

```sh
npm ci --prefix tools/three/native
npm ci --prefix tools/campus
node tools/three/build.mjs
node tools/three/reference/play.mjs city web ../qiushi-city
node tools/three/reference/play.mjs ox web ../ox-alpha-3d-game
cargo tide play examples/sky-post/main.ts --platform web
cargo tide play examples/beacon-isles/main.ts --platform web
```

每次选一个入口，或在不同终端运行。切换到原生窗口只需要把 `web` 换为 `macos`。前两个入口默认在回环地址 47836、47837 端口提供 Web 服务，可通过 `PORT` 调整。浏览器需要支持 WebGPU。macOS 首次构建需要等待，校园还需初始化大型场景。原生存档保存在 `target/reference/play/saves/<game>`，也可以指定独立的 `TIDE_SAVE_DIR`。Web 存档按浏览器来源隔离。自动验证使用单独的临时存档。

| 入口 | 怎么玩 | 已验证的范围 |
| --- | --- | --- |
| [风灯群岛](../examples/beacon-isles/README.md) | 空格出发，WASD 探索，收集两枚风印，按 E 开闸、护送信使、点亮灯塔。Q 地图，P 暂停，M 静音，R 清档重开 | 双端各 33 个节点，含 E 接委托、F 助攻、战败重试、两次读档、领奖和结算。另有 540 步支线与 1,320 步主线回放 |
| [求是之城 4e04504](https://github.com/jc371115833-cmd/qiushi-city/tree/4e04504aff259f905a7be6004753080e827ae1d7) | 原生端建议先在设置里选流畅。Enter 进入，WASD 移动，M 地图，B 车库，J 选委托。长板任务用 A/D 换道，松开回中线，蓝色讲义前按空格。Backspace 返回，I 切换音效 | 步行、暂停、地图、骑行、任务、计分、保存、重试、退回标题再入校。普通 Web 另测 T 切换天气、刷新后恢复里程和设置。其他活动未逐项验收 |
| [OX Alpha 20e5ca2](https://github.com/Imirushik/ox-alpha-3d-game/tree/20e5ca2299e95b0a99a01241e7b14db5e5786836) | Enter 开始，WASD 骑行，Shift 加速，空格跳跃，T 救援。P 暂停，M 静音，R 重开，结算后 V 回放，Backspace 返回面板 | 原作赛道、车辆、对手、物理、检查点、结算和回放。重新开赛后可返回宿主菜单。普通 Web 另测点击、移动、暂停恢复和重启。个别回放和终点机位会被地形遮挡 |
| [云港空邮](../examples/sky-post/README.md) | 点击或空格开始，准星变绿时投递。P 暂停，M 静音，R 重开 | 原创 TS 游戏，两端使用相同的场景、任务、按键、按钮和存档 API。验证送达三件、结算和重开后保留最佳次数 |

## 适配边界

两款外部游戏读原作 TS 入口，游戏仓库文件改动都是 0 行。启动器在打包时重定向 three、加载固定版本的插件、启用原作调试入口，并用 Tide3D 音效替换音频模块。无原版配乐。音频证据包括事件、混音器非静音采样及失败计数，听感没有做盲测。共用的 [play.mjs](../tools/three/reference/play.mjs) 负责本地打包、资源、服务和验证。两端使用同一个游戏 JS 包。Web 用浏览器 JS 和 Wasm/WebGPU，macOS 用 QuickJS 和 Rust/Metal。

- [校园适配](../tools/three/reference/city-live.js)和[中文界面](../tools/three/reference/city-live-ui.js)共 568 行。Web 保留原作 DOM 和样式，macOS 将原作操作、地图画布、任务提示和结算接到 GamePanel。地图数据来源沿用原作署名。部分 HTML 页仍只覆盖常见操作。
- [越野适配](../tools/three/reference/ox-live.js)、[界面](../tools/three/reference/ox-live-ui.js)和[样式](../tools/three/reference/ox-shell.css)共 504 行。两端均用 GamePanel 画菜单和 HUD，原作仍负责比赛。暂停时冻结比赛并保持最后场景，恢复后继续输入。以上行数含注释和空行，不含共用启动器、验证驾驶和引擎代码。
- 新游戏可以直接使用 `game.ui.mount()` 和 `game.ui.hit()` 管理多个交互面板。中文使用宿主字体，宿主不必完整实现 HTML 和 CSS。地图可直接提交图像数据。Rust 核心不依赖浏览器。
- 相机支持以不透明颜色和深度一起清屏，把有光照的场景画入 2D 纹理，再供后续支持的材质读取。双相机切换时，另一视角暂时看不到的批次将实例数置零以便复用。所属视角确认不可见或连续四次提交后仍未复用时释放。任意 `onBeforeCompile` 注入和水面、幕墙的最终反射合成仍有差距。校园显式开启 `unsupportedPrimitives = 'skip'` 并记录跳过的着色器点线对象，例如雨丝。默认渲染器仍严格报错。

## 如何复测

```sh
node tools/three/reference/play.mjs city web ../qiushi-city verify
node tools/three/reference/play.mjs city macos ../qiushi-city verify
node tools/three/reference/play.mjs ox web ../ox-alpha-3d-game verify
node tools/three/reference/play.mjs ox macos ../ox-alpha-3d-game verify
node tools/three/reference/post.mjs ../ox-alpha-3d-game
TIDE_CITY_LIVE=../qiushi-city TIDE_OX_LIVE=../ox-alpha-3d-game node --test tools/three/reference/{city,ox}-live.test.mjs
cargo tide simulate --entry examples/sky-post/main.ts --input examples/sky-post/replay.json --host macos --ticks 320 --headless --json
```

带 `verify` 的入口另行打包输入脚本，正常入口不带自动驾驶。Web 自动验证需要 [Chrome 与 Playwright](compare.md)。每次生成独立目录，包含 `verified.json`、截图和各阶段 JSON。`meta.buildId` 用于核对两端 JS 字节一致性。截图是相同游戏阶段，视角、画质、分辨率和帧时机可能不同。macOS 的 `surface` 记录该张图来自交换链还是同设备的离屏纹理。窗口受遮挡时验证程序允许离屏继续。真实玩家入口隐藏时停止绘制。本轮 Web 自动化视口为 1152×720，内部画布可动态变化。macOS 通过 Metal 输出 1920×1200，校园 16 张均来自交换链，OX 有 19 张来自交换链，只有菜单图来自离屏纹理。

- 校园以原作键盘事件和面板按钮完成长板任务。Web 自动档 15 个节点，macOS 流畅档多一个设置节点。两端均得到 17 张讲义、4 次跳跃、3 星，存档总分为 770 分，重试后任务进度清零。Web 截图时等待菜单过渡完成。成绩来自游戏结果和存档断言。
- 在同一台 Apple M4 的 macOS 流畅档、1920×1200 原生窗口，两次从 `course` 到 `jump` 都有 78 次主画面和 21 次额外绘制。保留跨视角的几何批次后该段墙钟耗时从 80.98 秒降至 12.18 秒。各取一次，包含宿主负载与截图等待，仍有明显卡顿。此处没有测量 GPU 时间或稳定帧率。
- OX 两端均经过 20 个节点、3 个检查点和终点。验证脚本调用原作固定步接口，每次显示前最多推进 36 步，合并部分绘制和地形视觉更新。通过 T 触发救援，不写入车辆位置、积分或成绩。本轮两端各触发 10 次救援，Web 第 4 名、macOS 第 1 名，特技均为 0 分。进度、名次和救援次数可不同，整局未验证无救援或高分特技。玩家入口使用原作实时循环。
- 独立像素测试在 three.js r180 和 Tide3D 的 WebGPU 路径验证后处理、清屏、带灯光的绿色方块、缩放和再次采样。80×50、128×50 两次中心读色均为原版 RGB(28,182,53)、Tide3D RGB(26,182,54)。没有据此推断整款游戏视觉一致。
