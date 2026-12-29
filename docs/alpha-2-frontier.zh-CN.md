# Alpha-2 第十一轮 · 从物理和渲染到第三人称生存建造

> 本文记录当轮实现。当前 SDK 和存档格式见[第三十四轮迁移说明](alpha-2-gameplay-boundaries.zh-CN.md)。

[正式计划](engine-plan.zh-CN.md) · [能力清单](capabilities.zh-CN.md) · [《林火守夜》操作与攻略](../examples/emberwatch/README.md) · [上一批](alpha-2-systems.zh-CN.md)

## 四个专项先验收

同一台 Apple M4，Web 用 Chromium 系浏览器与 WebGPU，窗口截图 1280 × 800。macOS 用 QuickJS、Rust 与 Metal，窗口目标 1920 × 1200。每个项目都源自一个 TypeScript 入口，普通版两端 `game.js` 字节相同。验收版在打包时附加输入与观察脚本，单独记录哈希。四个专项两端各 34 个检查点通过，macOS 全部从窗口纹理取帧。

| 专项 | 每端 | 验证动作和边界 |
| --- | ---: | --- |
| [冲量试验台](../examples/rigid-lab/README.md) | 9/9 | 同样的冲量得到 6 与 3 的水平速度。验证摩擦停点、回弹、双向过滤和 45° 挡板转向。动态箱体保持轴对齐，未做角速度或扭矩 |
| [飞行员操作台](../examples/rigging-lab/README.md) | 8/8 | [真实骨架](../examples/rigging-lab/CREDITS.md)左右手独立动作，验证事件、先后收尾、伸手、跑动、超出臂长及释放。腿部与对照骨架局部角差小于 0.01°。双骨 IK 仍由 SDK 执行 |
| [灯影水门](../examples/glow-lab/README.md) | 9/9 | 渐变天空、雾、昼夜、泛光开关及半径、换视角、恢复。全尺寸世界目标、三次低分辨率处理和最终合成。面板在最后绘制。目前调色和泛光只能二选一 |
| [松岛营地](../examples/frontier-lab/README.md) | 8/8 | 小屋旋转、建造，木材从 5 降到 2。拒绝重叠，换岛卸载模型、标签和碰撞体，回岛恢复，拆除退款与读档。仅流送 GLB 地标，程序化地形常驻 |

在各端灯影水门截图的纵向 17% 到 82% 内，比较任一 RGB 通道差异至少 8 级的像素。泛光开关改变 Web 28.795%、macOS 28.601% 的像素，关闭雾改变 65.963% 和 65.991%。两端恢复初态后该指标都为零。抽查 MIST 按钮同一个点，开关泛光前后均为 RGB (255, 208, 138)。这是同端效果开关检查，不能外推画质评分或 GPU 性能。

## 新工作流 · 用模型定义可持久化的建造物

以关卡内已有的 three.js 静态模型 `wall` 为例。目录中的物件可以用于家具、路障或营地。移动鼠标或角色时更新预览，确认时重新校验和扣料。

```ts
const camp = level.buildSite('camp', {
  pieces: { wall: { model: wall, size: [3, 2, 1], cost: { wood: 2 } } },
  resources: { wood: 6 },
  persist: true,
});
const target = () => [hero.position.x, hero.position.z - 3] as const;
level.onTick(() => { camp.preview('wall', target()); });
level.onInput('place', () => { camp.place('wall', target()); });
```

[建造与分区 API](../packages/engine/BUILDING.md) 让模型实例、标签与 Rust 盒体按需挂载。建筑 ID、位置、朝向与材料余额独立保存在关卡记录中。`setActive(false)` 可卸载表现和碰撞而保留记录，`persist` 用于随 `game.save` 保存。`AssetStream.regions` 让多个明确注册的区域按距离并发预取、进退和重试。未提供编辑器、自动切块、导航重烘焙、网络同步或跨版本存档迁移。

## 只读公开资料的游戏创作

四个专项第一次双端通过后，另起一个没有研发上下文的作者，只提供两个 SDK 的公开 Markdown 与类型声明，要求在空目录原创，不读实现、现成游戏或测试，不编译、不试跑。作者交付了狐狸守林人、程序化林地和敌人模型、营地建造、雷达、音效、昼夜、六波防守和存读档。集成人员随后接手测试。

- 冻结首稿 [main.ts](../examples/emberwatch/main.ts) 487 行、[art.ts](../examples/emberwatch/art.ts) 311 行、[hud.ts](../examples/emberwatch/hud.ts) 162 行，合计 960 行。首轮严格类型检查通过，识别到 45 个直接调用的引擎方法或构造器。三份 TS 交付前后逐字节一致，无平台分支。
- 首次 QuickJS 逻辑回放在读取可建造预览时失败。成功返回值多了一个 `reason: undefined`，无法通过严格 JSON 观察器。建造 SDK 现在只在失败时带上原因，新增成功和阻塞两种预览的回归。未放宽存档校验。
- 初版攻略从火塘前方直接横走，撞上了采空后的树桩。实测前进一米可绕过，已更新路线和验收输入。这说明物理阻挡需要同时在建造提示、地图与攻略里清晰表达。
- 游戏实际组合了角色胶囊、第三人称控制、范围查询、建造、进度、天空雾效、泛光、粒子、面板和音效。角色姿态由程序驱动，采集点常驻，敌人用简单追踪和尖桩判定。[分层动画和 IK](../packages/engine/ANIMATION.md)、区域流送与斜墙接触由专项独立覆盖。音效未作听感验收。

## 整局回放与结果

[交互脚本](../tools/three/reference/emberwatch.mjs)使用实际宿主的键盘入口进行点按。最初两次 macOS 全键盘回放在移动途中丢失持续输入，窗口失焦会清理物理键。最终两端的长按统一走 `game.input.set` 固定步回放，移动由角色控制器完成。测试未改坐标、时钟、材料或胜负状态。Web 另有一轮全键盘驱动通过。

| 核对项 | Web | macOS |
| --- | --- | --- |
| 交互检查点 | 26/26 | 26/26 |
| 日间采集与搭建 | 16 木、12 琥珀，建完余 6 木、6 琥珀 | 同左 |
| 拆除、退款、读档 | 恢复相同建筑 ID 和余额 | 同左 |
| 第 86 秒日出 | 6 波、24 击杀，生命 100，火塘 20 | 6 波、24 击杀，生命 100，火塘 36 |
| 无火塘路线 | 第 42 秒失败，重开清零 | 同左 |
| 截图来源 | 浏览器页面 26 张 | 窗口目标 17 张，窗口遮挡后 Metal 离屏目标 9 张 |

Web 页面按游戏相机宽高比居中，原生宿主的画布比例和取景略有不同。两端都能看见夜色、灯塔、日冕、敌人和 HUD。交互回放按状态截图后再输入，日间回防这一帧就相差 130 个模拟步，不能用它断定模拟结果是否一致。

[固定输入对照](../tools/three/reference/emberwatch-fixed.mjs)另用同一份输入和种子 11，重放采集、建造与战斗共 5,160 步，最后绘制一帧 640 × 400 图像。WebGPU 和 Metal 的最终 `components.run` 深度相等，均为胜利、24 击杀、生命 100、火塘 36。只比较公开的结算状态，不主张所有内部状态或每帧像素完全一致。

另以未附加观察脚本的 Web 包测试键鼠采集、点击预览、保存、刷新后恢复、点击暂停及重开。原生交互回放覆盖本局内的存取，macOS 跨进程恢复尚未验证。没有启动移动宿主，未做性能排名。

## 回归

修复预览后重新运行第九轮和第十轮专项，两端各通过 28 和 34 项。《花铃蜂》15 项、《天穹突袭》21 项也在两端通过。本轮新增每端 60 项，加上旧的 98 项，合计每端 158 项。另有 Rust 库测试 208 项、渲染集成测试 3 项、SDK 223 项、工具 58 项通过。Alpha-1 验收、无默认特性检查、Clippy 和格式检查通过。另启动五个 macOS 普通包各运行 45 帧。

全仓严格类型检查还发现一个向后兼容问题。[旧的范围查询示例](../examples/overlap-lab/main.ts)会以条件表达式在静态盒与传感器之间切换。补回公共配置的联合类型后，24 个入口全部通过。静态物体传质量、传感器传回弹等不兼容组合仍被拒绝。静态盘点识别 174 个直接使用的 SDK 方法或构造器，其中 91 个出现在两个或更多样例。

## 复跑

按[宿主准备](../tools/three/native/README.md#开始)和[构建步骤](alpha-2-labs.zh-CN.md)准备依赖、匹配版本的 Wasm 与原生宿主。回到仓库根目录执行以下命令。

```sh
node tools/three/sdk-usage.mjs
node tools/three/reference/labs.mjs all 11
node tools/three/reference/emberwatch.mjs all
node tools/three/reference/emberwatch-fixed.mjs
node tools/three/reference/labs.mjs all 10
node tools/three/reference/bellbee.mjs all
node tools/three/reference/skybreak.mjs all
node tools/three/reference/labs.mjs all 9
cargo tide verify alpha-1
```

专项与交互命令中的 `all` 可替换为 `web` 或 `macos`。脚本先输出结果目录。专项的 `labs.json` 包含各报告路径，游戏的 `report.json` 记录状态和包哈希，固定步对照另保存 `route.json` 和两张结算图。
