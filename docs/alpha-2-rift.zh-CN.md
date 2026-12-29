# 第 24 轮 · 《裂隙飞驰》独立创作与验收

两位作者各自做出了一款能玩到结算、能从中途存档继续的 3D 街机竞速游戏。两份交付都没有因换平台或验收改过游戏源码。**这次 Tide3D 版的 TS 少 21.1%，两位作者交付用时相差 4 秒。** 主要的行数差来自美术和界面文件，尚不足以说明换引擎能节省同样比例的开发成本。

[逐日航线 · three.js](../tools/three/reference/rift/vanilla) · [鸣砂航线 · Tide3D](../examples/rift-rush) · [冻结记录与逐文件统计](../tools/three/reference/rift/record.json) · [共同题目](../tools/three/reference/rift/brief.zh-CN.md)

## 怎么玩

按 G 出发、暂停或继续。赛车自动前进。按 A / D 换一条道，松开后才能再换。下一组障碍挡着能量核时，可用 E 开盾抢核。活过三个赛段的 60 秒并收集至少 6 核即可获胜。耐久归零或到达终点仍缺核都会失败。

在比赛进行中按 P，看到保存提示后关闭。在同一宿主与存储位置重启，恢复到存档时的暂停状态。按 G 续跑。R 随时回到待发，胜败结算后也不再续读旧进度。网页与本地程序各用各的存储。

```sh
cargo tide play examples/rift-rush/main.ts --platform desktop
cargo tide play examples/rift-rush/main.ts --platform web
```

## 先改接口，再做盲测

[上轮](alpha-2-relay.zh-CN.md)三位作者都为单次交互手写了动作所属步号。现在可直接查同一固定步的按下沿。

```ts
const initial = { cells: 1, lit: false };
let state = game.loadOr(initial);
game.afterPhysics(() => {
  if (game.input.pressed('restart')) state = game.restart(initial);
  else if (game.input.pressed('save')) game.save(state);
});
```

按键映射在构造 Game 时提供。`pressed` 可在 `onTick` 和 `afterPhysics` 重复读取，按了又松仍为真，持续按住不会在下一步重复触发。`loadOr` 在空槽或数据为 null 时返回独立初值。`restart` 覆盖进度、清空任务计数与关卡快照，保留当前场景和全局步号。需要重建时再调用 `levels.go`。详见[存档语义](../packages/engine/README.md#续玩与重开)。

将[中继站第一份](../examples/relay-station/one.ts)改成[简版](../examples/relay-station/simple.ts)，非空行从 49 减到 32。两端各 18 个采样复查交互、存档、恢复与重开，另测 QuickJS。这是维护者迁移，未发给两位作者。

**实际采用情况**　鸣砂航线的六个动作都用了 `pressed`，作者仍选了 `game.load<Run>()`、`fresh()` 和 `game.save(null)`。比赛只恢复进行中的存档，读回后要暂停，结束时让进度失效。这款游戏没有持久化任务与关卡，写 null 能满足玩家需求，但并未删除槽位。这里没有独立作者自然采用两个新存档接口的证据。保留旧接口和原稿，先改进文档的选择指引。

## 创作成本

计划 `b22a9c1`，SDK 冻结 `3d0bdb5`，原稿 `83f94d1`。对照为 three.js r188 `9f75186752b0f456519e854f49f326e368bfa956`。两名独立 Agent 使用全新上下文、独立空目录，只提供公开文档与类型、题目、各自工具链约束和等额 Web 黑盒试跑。隔离靠任务约定和目录分离，没有操作系统级封锁。两位作者自行生成全部场景、车辆、路况、界面和提示音。不共享美术、游戏模板或对方代码。

每人限 10 分钟、最多 6 次试跑。试跑前封存源码，做严格类型检查，观察待发和 G 开跑。胜利路线由作者给出，其他检查由验收方追加。验收工具在游戏外开发，未给作者传入解法。三次试跑的末稿与两份交付 TS 均逐字节相同。作者 README 中的自测范围只描述交付前。

| 项目 | 逐日航线 · three.js | 鸣砂航线 · Tide3D |
| --- | ---: | ---: |
| 首次试跑开跑 | 366.0 秒 | 307.4 秒 |
| 交付用时 | 9 分 18 秒 | 9 分 22 秒 |
| Web 试跑 / 类型诊断 | 3 / 0 | 3 / 0 |
| 首稿非空行，原始 / 统一格式 | 904 / 1695 | 723 / 1263 |
| 交付非空行，原始 / 统一格式 | 982 / 1792 | 823 / 1413 |
| 首稿至交付改动，统一格式 | 5 文件，+119 −22 | 3 文件，+181 −31 |
| 换平台需改游戏 | 0 行 | 0 行 |

每组 6 个 TS 文件。统计包含注释，排除 README、宿主、构建和测量工具。Prettier 3.5.3，TypeScript，单引号，行宽 100。增删为两版之间的 git diff，含空行。首次可玩取第一次观察到比赛步数增加，包含固定等待。用时包含阅读、创作、试跑和说明，首次封存前的返工不可见。没有测 token 成本、后续需求变更或长期维护工时。

入口和比赛状态文件分别为 289 与 223 行。其余四个文件覆盖 HUD、赛车、场景和绘制辅助，分别为 1503 与 1190 行，占总差额 379 行中的 313 行。文件职责有交叉。逐日自行维护键盘、焦点、固定步、Web Audio 和本地存储。鸣砂使用引擎输入、固定步、音效与宿主存储。两版都自行实现赛道与碰撞规则。本轮只比较两份作品，无法把美术取舍和 SDK 贡献拆成因果比例。

## 玩法与画面

在同一台 Apple M4、1280 × 800、DPR 1 实测。Web 为 Chrome 的 WebGL 2 和 WebGPU。macOS 对照组使用独立 WKWebView 程序运行 WebGL 2，Tide3D 使用 QuickJS、Rust 与 wgpu Metal。每款游戏在两端共用同一份普通游戏包。测量包在构建时另加读数和回放，不改磁盘上的游戏代码。

| 结果 | 逐日航线 | 鸣砂航线 |
| --- | --- | --- |
| 正常通关，两个宿主相同 | 24 核，6/6 耐久，格挡 5 次，26400 分 | 20 核，4/4 耐久，格挡 4 次，17200 分 |
| 开跑后不操作 | 第 1240 步撞毁 | 第 880 步撞毁 |
| 验收方另选的缺核路线 | 第 3600 步，耐久 1、5 核，失败 | 第 3600 步，耐久 1、5 核，失败 |
| 开盾时存档 / 续玩 60 步 | 第 666 / 726 步 | 第 826 / 886 步 |
| Web 对各自 macOS 的 RGB 平均绝对差，满量程 255 | 平均 2.2300，最高 4.4643 | 平均 1.8485，最高 3.1135 |

- **逐日**　落日、远雾、路面纹理和三道尾焰更能表现速度。车道预警靠近视线中心，连收奖励有额外反馈。逆光处远景偏亮。WebKit 开场标题略低，部分尾焰能看到彩色噪点。
- **鸣砂**　拱门、旗帜和护栏把弯道勾得很清楚，车身占屏较小，更容易提前看到前方。路面细节较少，红色路障在暖色山壁前对比偏弱。预警靠近底边，需要下移视线。Metal 与 Web 标题字重、基线有差异。
- **玩法**　逐日有 24 组路况，鸣砂有 26 组。两者都有换道、预警、格挡、受伤、拾取、暂停、结算和重开。各自分值与难度不同，不用得分排高低。两位作者都选择了暖色峡谷、冰区和暗色终段，视觉样本多样性仍有限。
- **证据**　每个宿主 22 项检查通过，共 88 项。每款 30 个常规跨端检查点，另有 3 个缺核路线检查点。带盾存档后真正重启，读回时暂停，继续 60 步和冲线时与连续路线一致。重开后再次冷启也不恢复旧档。两款作品各自的常规采样状态、事件历史和相机均匹配。对不同作品不算像素误差。同作品的图像统计只覆盖 30 对截图，另做目视复核，无逐像素相同或自动画质评分承诺。
- **实玩边界**　四个宿主均按固定步回放完整胜败流程。另以普通 Web 发布包走真实时钟和浏览器键盘，按攻略完整跑过 60 秒。macOS 常速窗口另外验证起步、换道、护盾、保存键、暂停、继续与重开，输入由测试程序派发。没有组织人类玩家测试、听音验收或性能排名。

## 冻结后发现的问题

1. 冻结版玩法全部通过，唯一失败是 Web 画布内部高度 799。投影矩阵反算高度得到 799.9999999999999，向下取整少一行。`dbd90b6` 补偿浮点误差并限制边界。Tide3D 的双端平均差从 3.8538 降至 1.8485，最高差从 5.2878 降至 3.1135。
2. 额外关卡测试发现，在构造关卡时重开或读档，切关前采集的旧快照可能随后覆盖恢复值，造成角色与任务进度混合。`a44e213` 和 `dff905c` 统一保护。旧代码在构造或退出回调里读档，现在会同步抛错。请移到 `go` 前或 `clear` 返回后。最新引擎 254 项测试通过。
3. 早期测量工具在启动前缓存了尚未创建的默认渲染器。工具改为启动后取值，保留两份原稿。冻结记录单独保存。修正后重跑 Tide3D 两端，与未变的 three.js 结果复核。新增关卡保护没有改变本次比赛逻辑。

下一轮优先验证带任务和关卡的游戏能否自然选用新存档接口，增加一次两组相同的需求变更以测维护成本。另查原生文字基线和 WebKit 尾焰噪点。暂不增加竞速专用 API。

## 从仓库根目录复跑

按[宿主准备](../tools/three/native/README.md)与[浏览器说明](compare.md)准备 three.js r188、Node、Rust、Chrome 与 Playwright。全套需要 Apple Silicon Mac、macOS 14 以上、Xcode 和可见窗口。Web 独立采样可仅执行 `run.mjs three web`。

```sh
set -e
npm ci --prefix tools/three/native
npm ci --prefix tools/campus
node tools/three/build.mjs
npm install --prefix target/tide3d-three --ignore-scripts
npm test --prefix packages/engine
cargo build --locked --release -p tide3d-js --bin tide-view --bin tide-agent
mkdir -p target/rift-wk
xcrun clang -O2 -fobjc-arc -mmacosx-version-min=14.0 -framework Cocoa -framework WebKit tools/three/reference/polar/WebKit.m -o target/rift-wk/Rift-WebKit
suite=tools/three/reference/rift
node "$suite/run.mjs"
node "$suite/shortfall.mjs"
node "$suite/live-web.mjs"
node "$suite/live-mac.mjs"
node "$suite/verify.mjs"
node "$suite/realtime.mjs"
node "$suite/publish.mjs"
python3 -m http.server 47864 --bind 127.0.0.1 --directory target/rift/site
```

打开[对照页](http://127.0.0.1:47864/)。`target/rift/summary.json` 记录常规检查和差分。`shortfall` 记录缺核复测。`realtime` 保存按键时间、文件摘要与实玩截图，按实际画面判断结果。真时钟下调度延迟可能改变成绩。`record.json` 是这次试验的历史数据，重新运行不会生成新的作者用时。
