# Alpha-2 第 23 轮 · 雾岬中继站

[试玩与操作](../examples/relay-station) · [独立作者的试题](../tools/three/reference/relay/brief.zh-CN.md) · [三份首稿记录](../tools/three/reference/relay/trials.json) · [研发计划](engine-plan.zh-CN.md)

上一轮[《极夜温室》](alpha-2-polar.zh-CN.md)的作者遇到主光添加顺序限制，还为移动、交互和存档自行处理了碰撞。这轮给三个独立作者同一座码头，检查他们能否只靠公开资料把同一步的碰撞、供电和保存串起来。

**三份首稿均在 Web 和 macOS 通过。** 三位作者都选择了原生角色胶囊和 `afterPhysics`，没有手写墙面截断、重排灯光或为不同平台分支。作者之间不共享对话。题目明确给了胶囊尺寸与结算顺序，文档包含类似用法。这个结果只适用于给定任务和资料。

## 交付给开发者的三项能力

| 能力 | 用法与边界 |
| --- | --- |
| [方向光](../packages/three/README.md#directional-lights-and-shadows) | 开启阴影后，给主光设置 `sun.castShadow = true`。每次渲染从当前相机可见的灯里选中唯一申请投影的方向光。无投影时保留首盏可见方向光。其他方向光仍占用局部灯的八个槽位。方向光阴影与需要投影相机的聚光灯共用一份预算，冲突会报错。 |
| [固定步](../packages/engine/PHYSICS.md) | `onTick` 提交行走等意图。Rust 结算、同步位姿、处理触发与拾取后，`game.afterPhysics` 或 `level.afterPhysics` 每步运行一次。可在这个回调里读取 `body.worldPosition`、处理互动并保存。关卡退出自动注销。 |
| [QuickJS 冷启动](../tools/three/native/README.md) | `check-save.mjs` 在临时存储里运行两次独立的无窗口 QuickJS 进程。第一次播放输入并写入，第二次在第 0 步读取，用 `scene.userData.trial` 比较展示给测试器的字段。普通模拟默认不连磁盘。 |

例如，已有按键映射和角色的游戏可以把进度保存放在结算之后。

```ts
let saveTick = -1
game.input.on('save', ({ tick }) => { saveTick = tick })
game.onTick(() => body.walk(game.input.axis()))
game.afterPhysics(({ tick }) => {
  if (tick === saveTick) game.save({ position: [...body.worldPosition] })
})
```

## 三次独立创作

先提交计划 `82907a6`，再完成 SDK 和宿主 `1666207`，冻结于 `a2c161e`。作者只收到题目、[接口](../tools/three/reference/relay/stage.d.ts)、公开说明与类型、相同的黑盒试跑入口。按独立上下文和分目录隔离，未做系统级访问隔离。每人最多三次试跑。试跑前封存入口，执行 TypeScript 严格检查、QuickJS 四字段验证，再返回 Web 启动画面。完整双端回放由验收方在交付后执行。

| 入口 | 原始非空行 | 统一格式后 | 记录耗时 | 首次试跑 | 首稿至交付改动 | 跨端改动 |
| --- | ---: | ---: | ---: | --- | ---: | ---: |
| [one](../examples/relay-station/one.ts) | 49 | 55 | 57 秒 | 通过 | 0 行 | 0 行 |
| [two](../examples/relay-station/two.ts) | 52 | 62 | 54 秒 | 通过 | 0 行 | 0 行 |
| [three](../examples/relay-station/three.ts) | 49 | 55 | 57 秒 | 通过 | 0 行 | 0 行 |

行数含注释，只计交互入口。统一格式使用 Prettier 3.5.3，宽 100，仅在内存中执行。共享的 [291 行舞台](../examples/relay-station/stage.ts)和[91 行绘制工具](../examples/polar-greenhouse/art.ts)负责造型、相机、灯、键位、界面及读数，均排除在创作成本外。耗时来自每位作者的开始及结束记录，包含试跑和笔记。首次运行前的编辑不可见。没有另设纯 three.js 作者，不能由此推算完整游戏的投入、节省比例或 AI 普遍成功率。

## 双端证据

Apple M4，Chrome 159 WebGPU 和 QuickJS + wgpu Metal 窗口，1280 × 800，固定 60 Hz。每份入口在两个宿主分别执行保存、重启、重开后再次启动三个进程阶段。外部[回放器](../tools/three/reference/relay/driver.mjs)接管循环并经宿主按键路径推进，读取实际位姿和界面数据。仅光照检查临时重排两盏灯和切换投影。按阶段校验两个宿主测试包的 SHA-256 相同。Metal 每个采样点检查真实表面，采集期间无离屏帧。

| 检查 | 三份首稿的共同结果 |
| --- | --- |
| 方向光与补光 | 同一步交换顺序再还原，两个宿主各自 RGB 平均绝对误差均为 0。主光在前时单独关闭阴影，误差为 4.248，12.541% 的像素至少一个通道相差超过 16。 |
| 碰撞与交互 | 从起点向右的第 26 步在 X≈0.6000，提前按住 E 即使抵墙也不会点亮。另一路继续按住 D，第 27 步同时按 E、P（双端回放已包含前置操作，对应绝对步号 58、59），角色被挡在 X≈0.6565，越过 0.63 的交互门槛，电池 1→0，启动 0→1。 |
| 离开、重启与重开 | 保存后退回，重启第 0 步读回保存处的三轴位置和状态。重复 E 不再扣料，左挡块将角色限制在 X≈−3.6565。R 重开后再次启动，回到 X=−2、灯灭、电池 1、启动 0。 |
| 画面对照 | 每份 18 对，共 54 对。所有采样的两端位置在 0.00001 米内一致，步号与业务状态一致。每份的平均 RGB 绝对误差 0.3742 / 255，单帧最大 0.3803 / 255。 |
| 正常发布包 | 三份游戏分别核对 Web 和 macOS 的发布包哈希。Chrome 用 Playwright 键盘实际操作并刷新两次，保存与恢复画面一致。三个未插桩的 Metal 窗口各运行到 30 帧上限后正常退出。原生同一步输入由回放器验证，未做人手键盘试玩。 |
| 追加边界 | [17 条 QuickJS 路线](../tools/three/reference/relay/edges.mjs) × 3。42 条正常恢复，另 9 条以 R 重置结束，按预期得到 `UNCHANGED`。测试逐条确认写入步、槽位、独立进程命中、恢复后等于初值。 |

用同一工具回查未改动的《极夜温室》。分别在第 990 步运输中、第 2580 步抢修中、第 3180 步运输时同时下单和保存，新进程第 0 步的 31 个字段每次都一致。该项只检查启动恢复。

### 公开披露的修正

- 最初的检查器把 Z 轴偏离轨道和两端是否一致都按 0.00001 米判定，三轮在两端各有一项失败。单次短路线最大侧偏为 0.222 毫米。改用[角色碰撞间隙](../src/simulation/character.rs) 0.68 × 0.005 = 0.0034 米检查这条短路线的侧偏，同时增加三轴存读对照。跨端与读档仍用 0.00001 米。单独用 Node/Wasm 连续左右各 60 步、往返 10,000 次，最大侧偏 6.225 毫米，20,000 个单程均触发对应碰撞，未穿墙或卡住。侧偏仍存在。
- 跨端画面原先只记录误差。验收后为这个固定镜头加入逐帧条件，平均绝对误差不超过 2 / 255，任一通道差超过 16 的像素不超过 2%。故意把点灯帧替换成开场帧时，误差 6.7937，检查失败。此阈值只能发现明显错画。
- 冻结结束后，回归检查发现 `advance(0, events)` 在固定步回调内排队会报错。`c6b5976` 恢复该行为，仍禁止重入推进。重跑后三份作者脚本不变，冻结版与修复版的 108 张对应 PNG 逐字节一致。随后 `40974ae` 修复验证器早于同步注册的 `renderer.ready` 回调取样的问题。复测 QuickJS 及 51 条边界路线。异步资源加载及后续 `await` 仍需游戏自行安排。
- R 覆盖当前进度。第一份写回初始对象，另外两份写入 `null`。这两种写法都会保留槽位，也不会自动清空已有任务和关卡，见[续玩与重开](../packages/engine/README.md#续玩与重开)。

## 下一步的取舍

三份首稿都为 E、P、R 各保存步号，重复写了三个变量和三个监听器。优先评估只读的 `input.pressed(action)` 是否能在两个阶段读到同一按下沿，覆盖按下即松开、补步和重开。第 23 轮冻结时没有这个接口。[第 24 轮](alpha-2-rift.zh-CN.md)已实现并复测。

[库存小样例](../examples/relay-battery)用 62 行 TS 将一块电池交给背包管理，建造与抢修同步竞争，覆盖预览、取消、完工、拆除退款和 JSON 读回。四项 Node/Wasm 测试通过。当前只适用于一个同步写入方，缺料是唯一的自定义阻挡原因。先保留示例，待出现第二种材料与独立禁建规则再决定接口。

## 从仓库根目录复跑

先按[原生宿主说明](../tools/three/native/README.md)准备工具链、three.js r188 和 npm 依赖，按[浏览器说明](compare.md)准备 Chrome 和 Playwright。完整回放需在可显示 Metal 窗口的 macOS 上执行。

```sh
npm ci --prefix tools/three/native
npm ci --prefix tools/campus
node tools/three/build.mjs
npm install --prefix target/tide3d-three --ignore-scripts
cargo build --locked --release -p tide3d-js --bin tide-view --bin tide-agent
node tools/three/native/check-save.mjs examples/relay-station/one.ts --input D:26,DEP:1 --fields x,lit,cells,uses
node tools/three/native/check-save.mjs examples/polar-greenhouse/main.ts --input D:72,E:1,-:1126,A:138,E:1,-:1841,QP:1
suite=tools/three/reference/relay
node "$suite/run.mjs" quickjs
node "$suite/run.mjs" web
node "$suite/run.mjs" metal
node "$suite/verify.mjs"
node "$suite/live-web.mjs"
node "$suite/edges.mjs"
node "$suite/publish.mjs"
for id in one two three; do
  TIDE_SAVE_DIR="$(mktemp -d)" TIDE_FRAME_LIMIT=30 TIDE_VIEW_SIZE=1280x800 \
    target/release/tide-view "$PWD/target/relay/site/$id/game.js" || exit 1
done
python3 -m http.server 47863 --bind 127.0.0.1 --directory target/relay/site
```

打开 [http://127.0.0.1:47863/](http://127.0.0.1:47863/)。`target/relay/summary.json` 记录逐帧差异和检查结果，`edges.json` 记录输入路线。页面左侧是 WebGPU 截图，右侧是 Metal 截图。试玩链接打开普通 Web 发布包。
