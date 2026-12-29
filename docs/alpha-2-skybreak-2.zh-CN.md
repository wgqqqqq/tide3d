# Alpha-2 第八轮 · 天穹突袭的第三人称动作关卡

> 本文记录当轮实现。当前 SDK 和存档格式见[第三十四轮迁移说明](alpha-2-gameplay-boundaries.zh-CN.md)。

[正式研发计划](engine-plan.zh-CN.md)以 [RFC v1](architecture-rfc-v1.zh-CN.md) 为基线。[上一轮](alpha-2-skybreak.zh-CN.md)验证了角色通过坡桥和渡台。这一轮把瞄准、闪避、破盾、首领战和重开接到[同一个 TS 入口](../examples/skybreak/main.ts)。只验收 Web 与 macOS，移动端仍需另行验证。

## 四条 P0

| 接口 | 游戏使用方式 | 适用范围 |
| --- | --- | --- |
| [`model.animator(states)`](../packages/engine/ANIMATION.md) | Idle、Run、Jump 是基础循环，Strike、Hurt、Dash 依次提高优先级。用归一化标记同步站立射击声，动作结束回到最新基础状态 | JS SDK 在固定步推进 AnimationMixer，渲染端做 GPU 蒙皮。只混合整段动作。移动和腾空射击保留跑跳姿态，未做上半身遮罩 |
| [`level.thirdPerson(body)`](../packages/engine/THIRD-PERSON.md) | 默认读移动和拖动轴。`rig.update({face, lockOn, sprint})` 控制转向、镜头和闪避加速。渡台用世界方向过滤避免提前走出平台 | 沿用 Rust 胶囊、支撑与射线查询。相机跟随最近一次物理快照，避障只测单条射线。无碰撞装饰和近裁面边角仍可能穿插 |
| [`level.combat(options)`](../packages/engine/COMBAT.md) | TS 计算距离、选择目标，Rust 每步一次处理攻防、蓄力、冷却、无敌时段和击杀。四架巡逻机与一个带盾首领共用规则 | 单玩家和 1 至 32 名固定敌人。游戏用 `Infinity` 表示不可互相攻击。没有弹道求交、通用视线判断或战斗中途读档 |
| [`game.loadScene(layout, files)`](../packages/engine/SCENES.md) | [清单](../examples/skybreak/ridge.json)配置 27 个节点，使用一个静态 GLB 中的五种部件。`asset.spawn(level)` 注册标签、碰撞体和平台。重开只重建实例 | 静态子树按文件键共享资源。场景清单只支持盒体、四向静态坡面和移动盒体。骨骼角色单独加载。离场按关卡清理，文件在调用 `asset.dispose()` 且实例全部退出后释放 |

与 RFC 的分工一致。Rust 可独立使用 [战斗模块](../crates/tide3d-combat/src/combat.rs)。关卡规则、镜头、选敌和动画状态转换保留在 SDK 和 TS。游戏没有分平台的输入、加载或渲染代码。保留已有 QuickJS、wgpu、Rapier 及 GPU Driven 路径。

## 双端实测

同一台 Apple M4。两个发行目录中的 `game.js` 字节相同，SHA-256 为 `9ebe1a2e56c4f8fec5534d260de51d987b076f04c7b4f4e38608ee360dbbc34f`。自动验收在构建时额外附加输入与观察脚本，单独记录 `verificationBuild`。游戏代码没有验收分支。

| 宿主 | 画面采集 | 脚本检查 | 到门时 |
| --- | --- | ---: | --- |
| Web，Chromium 系浏览器，WebGPU | 1280 × 800，包含 HUD | 21/21 | 击杀 5，遗物 2，成功闪避 1，剩余生命 1 |
| macOS，QuickJS，Metal | 1920 × 1200，原生窗口，包含 HUD | 21/21 | 击杀 5，遗物 2，成功闪避 1，剩余生命 1 |

[输入脚本](../tools/three/reference/skybreak.mjs)依次验证就绪、锁定、回正、拖动、预警、承伤、闪避启动、免伤、站立射击、首杀、上坡、搭乘、靠岸、跳障、进入竞技场、破盾、开门、胜利、重开、跌落、再次重开。两次重开都检查角色生命和护盾、首领护盾、遗物、击杀、位置与最佳时间。每个检查点的静态场景实例数和加载文件数均为 1。未覆盖三枚遗物全收集路线。

两端的起点、首领、光圈、血条、遗物和通关界面可见。截图时动作和敌人位置会相差几个模拟步，未做逐像素一致性判定。原生音频观察到非静音帧，失败计数为 0，未做听感评测。[固定姿态材质对照](../tools/three/reference/skybreak-materials.mjs)在原生离屏渲染中分别关闭法线图、金属粗糙度贴图和环境光照，改变 37,395、55,069、55,064 个像素。这说明三个通道参与了输出，不能单独证明物理精度。

普通 Web 包另通过浏览器模拟多指输入，完成连射、移动、起跳、通关、保存和按钮重开。只向前走再停下的键盘路线触发 `KNOCKED OUT`，按 R 后回到起点。普通 macOS 包通过启动和初始画面采样，整局操作由验收包覆盖。以上是本地自动化实测，没有真人盲玩或移动设备结论。检查点之间包含截图等待，通关用时不用于比较渲染速度。

## 稳定性与回归

- 开发中一次 macOS 拖动检查超时，未确认根因。独立复跑通过。最终脚本先等初始帧、锁定并回正后再检查拖动。仍需在不同窗口焦点状态下观察。
- 旧样例 Puddle Pilot 双端各 16 项通过。Reef Relay 初次在 Web 重开时读到零个 GPU 骨骼批次。资源异步挂载时，画面统计可能仍属上一帧。[验收脚本](../tools/three/reference/reef-relay.mjs)改为在首次就绪、读档和重开后各等待一次呈现，再执行原有断言。两端各 13 项复跑通过。
- SDK 169 项、工具与宿主脚本 71 项、所选 Rust 库 195 项和渲染集成 3 项通过。严格 TypeScript 检查包含本轮关卡和[场景文档示例](../packages/engine/SCENES.md)。Rust 最小功能构建、Clippy、格式检查和 `cargo tide verify alpha-1` 均通过。

## 复跑

按[环境说明](../tools/three/native/README.md)准备固定版本 three.js、Wasm、Rust、支持 WebGPU 的浏览器及 Playwright。使用带图形桌面的 Mac，运行时保持测试窗口可接收输入。只想试玩可直接看[操作指南](../examples/skybreak/README.md)。

```sh
cargo tide build --platform web examples/skybreak/main.ts
cargo tide build --platform macos examples/skybreak/main.ts
cargo build --locked --release -p tide3d-js --bin tide-js --bin tide-view --bin tide-agent
npm test --prefix packages/engine
node tools/three/reference/skybreak.mjs all
node tools/three/reference/skybreak-materials.mjs
node tools/three/reference/puddle-pilot.mjs all
node tools/three/reference/reef-relay.mjs all
cargo tide verify alpha-1
```

双端检查的第一行输出为独立结果目录，内有 `report.json`、`web/*.png` 和 `macos/*.png`。每次使用独立存档目录。普通试玩包沿用 `skybreak.2` 存档键，只保存最佳用时。
