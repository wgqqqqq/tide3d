# Alpha-2 第十二轮 · 同一座建筑从受损到卸载、读档与拆除

> 本文记录当轮实现。当前 SDK 和存档格式见[第三十四轮迁移说明](alpha-2-gameplay-boundaries.zh-CN.md)。

[研发计划](engine-plan.zh-CN.md) · [能力清单](capabilities.zh-CN.md) · [上一轮](alpha-2-frontier.zh-CN.md)

本轮验证一个小问题。作者给现有建筑增加耐久后，换区、读档和永久拆除各要维护多少状态？两位独立作者都完成了任务。新版 SDK 将每座建筑与它的状态保存在一起，**这次首稿的改动量却更大**。先保留已经验证的生命周期接口，受击、维修、奖励与关闸条件继续由游戏定义。

## 一个模型，三种操作

假设 `level` 是当前关卡，`model` 是现有的 three.js 对象，`grid` 是关卡拥有的 `NavGrid`。

```ts
const camp = level.buildSite('camp', {
  pieces: {
    spikes: {
      model, size: [2, 1, 1], state: { hp: 36 },
      onSync(node, state) { node.scale.y = Number(state.hp) / 36 },
    },
  },
  navigation: { grid, origin: [-10, -10] },
  persist: true,
})
const wall = camp.buildings[0] ?? camp.place('spikes', [0, 0])
if (wall) {
  camp.setState(wall.id, { hp: 24 })
  camp.setActive(false)
  camp.setActive(true)
  camp.remove(wall.id)
}
```

| 操作 | 留下的内容 | 引擎管理的变化 |
| --- | --- | --- |
| 更新字段 | 原 ID 和新值 | 已挂载时调用 `onSync` 更新克隆模型。外观缩放不改变占地或碰撞尺寸 |
| 卸载后重挂 | ID、位置、朝向、字段与资源余额 | 暂时注销对象、碰撞体和导航占用。再次挂载时重建并应用字段 |
| 永久拆除 | 当前站点不再持有这条建筑记录 | 释放占用。是否退材料由调用方选择。先前已保存的快照仍可读回 |

[建造 API](../packages/engine/BUILDING.md)仅支持数字、布尔和字符串字段，`persist` 随 `game.save` 保存。站点是否激活由游戏或区域决定。`onSync` 只用于同步表现。当前字段类型是标量联合类型，作者读取数字仍需要收窄类型。

独立的静态门使用 [`level.barrier`](../packages/engine/SCENES.md)，由所属关卡或已挂载的场景管理清理。网格立即更新，新增盒体在下一次物理步提交后可查。多个门或地形重叠时，关闭或释放其中一个障碍不应改掉其他占用。四向 [`NavGrid`](../packages/engine/NAVIGATION.md) 使用现有 Rust A*，`pathToAdjacent` 适用于单格目标。移动中的门扇、防夹距离、群体避让和动态导航网格烘焙不在自动处理范围。此次更改在 SDK、样例和测试层，沿用已有 Rust 物理、寻路和渲染实现。

## 两份独立改稿

以 `c189364` 的[《林火守夜》](../examples/emberwatch/README.md)为共同起点。两个隔离作者分别拿到同一游戏源码、公开文档和类型声明。A 使用旧 SDK，B 使用 `43ab5f3`。两人都看不到引擎实现、对方的结果或验收脚本。需求包括击打与修复尖桩、白天卸载和恢复营地、保存休眠状态、兼容旧进度、清除废弃记录和保留原玩法。先冻结首稿，再由验收者在各自版本的 SDK 上执行同一份测试。

| 对照 | TS 增加 / 删除 | 增删合计 | 严格类型 | 尖桩交互，每端 | 建拆 100 次后读档，孤儿键 |
| --- | ---: | ---: | --- | ---: | ---: |
| 原始游戏，改稿前 | — | — | — | 未提供这些操作 | 100 |
| A，旧 SDK | 72 / 18 | 90 | 通过 | 16 / 16 | 0 |
| B，新 SDK，已采用 | 79 / 26 | 105 | 通过 | 16 / 16 | 0 |

- 统计 `git diff --numstat` 中全部 TS 行，含注释和空行。两份均只改 `main.ts` 和 `hud.ts`。A 净增 54 行，B 净增 53 行。B 增删合计多 15 行，不能据此宣称开发提速。作者不同且每组仅一次，行数不等于工时。
- A 维护两个字典、拆除包装函数和恢复时的筛选。B 直接读写建筑的 `state.hp` 与 `state.cd`，旧字典只在导入历史存档时读取。新方案的价值在于统一状态的存放与清理位置。原始版本已暴露的孤儿键是存档问题，未测量内存泄漏。
- 两组均通过 QuickJS 无头建拆测试。第 1、10、100 次以及重读后，建筑、保存的建筑条目和孤儿键均为 0，木材为 4。另用模拟旧存档恢复一根耐久 12 的尖桩，丢弃已不存在建筑的生命与冷却键。未穷举所有旧存档和损坏输入。
- 首次验收误把持续采集写成点按 E，改为按住后通过。游戏 TS 首稿没有因此修改。两版是否通过只针对表中相同用例，完整守夜和额外夜战只验收采用的 B 版。

## 两端实际运行

在 Apple M4 上使用 WebGPU 浏览器和 macOS QuickJS / Metal。先验收两个独立样例，再做游戏改稿和整局回归。每一行按检查点计数，同一路线里的重复操作也计入，不能解读为独立引擎功能数。

| 样例或游戏 | 每端检查点 | 验证内容 |
| --- | ---: | --- |
| [松岛营地](../examples/frontier-lab/README.md) | 12 | 初始路径 7 格点，旋转建造后阻断，卸载时恢复，重挂时仍受损。拆除再换方向建造可以走 11 格点的绕路 |
| [双桥邮差](../examples/barrier-lab/README.md) | 11 | GLB 北闸与程序化南闸共用同一接口。两桥关闭时等待，通行时走 10 格或绕 16 格，复查两次卸载和重挂 |
| 林火守夜，营地 | 16 | 尖桩 36 降至 24，卸载后停表和存档。重挂修复，再读回受损进度。检查原位置物理查询、模型高度、退款和新 ID |
| 林火守夜，夜兽破障 | 12 | 白天把尖桩削至 12，建火塘后不再攻击。夜间拒绝卸载。夜兽第一口将耐久降至 3，第二口摧毁尖桩并被反伤击败，原位置无碰撞体，木材没有返还 |
| 林火守夜，整局 | 26 | 采集、预览冲突、暂停、存读、六波战斗、胜利、受冻失败和重开 |
| [风灯群岛](../examples/beacon-isles/README.md)，讨伐与救援 | 70 × 2 | 两条路线均经历三次重新进入。风印不足时保留最后 1 点耐久，任务完成后击破。修复保持通行，信使经过时拒绝关闸，离开后可关再开，最终点灯、重开 |

共计每端 **217** 个检查点。验收包额外附加观察与输入脚本。首次夜战双端通过时有 4 张原生截图使用了离屏采集。单独复跑 macOS 后，收录的 217 张 Metal 截图均来自窗口。分别记录运行状态和 1280 × 800、1920 × 1200 截图。普通发行包不带验收脚本，四个入口的 `game.js` 逐一核对 Web 和 macOS 字节相同。画面用于观察差异，未设置逐像素一致的通过条件。

**实时输入与固定步分开看。** 两端交互路线都以 100 生命、24 击杀守到第 86 秒，火塘剩余耐久 Web 52、macOS 36。两端抓图和按键时机不同，准备持续挥斧时游戏分别推进到第 639 和 587 步。这组记录不能单独归因于模拟或渲染。另用[固定输入](../tools/three/reference/emberwatch-fixed.mjs)和种子 11 运行 5,160 步，公开的最终 `components.run` 深度相等，火塘均剩 36。固定步工具注入种子和驱动脚本，只绘制末帧。

**验收中的问题。** 首条夜战路线缺火塘，角色第 2,520 步冻死。增加实际采集与生火后，原生回放在换方向时还出现过前一段移动未结束的问题，现等待前次移动释放后再转向。松岛营地在一次批量复跑中错过了离岛状态，观察到已返回松岛，原因未确认。未改断言，整批复跑及随后三次 macOS 独立复跑均通过。键鼠与模拟输入覆盖的环境不同，不能据此推断触屏、音效听感或真机表现。

**仍缺一项关键证据。** 夜兽使用游戏原有的直线追击和近距离判定。整局获胜不要求尖桩，导航绕行和破障由不同用例验证。尚未验证同一只敌人在绕行和破障之间自主选择。已有证据足以保留轻量接口，暂不增加通用受击系统。

## 复跑

先按[宿主说明](../tools/three/native/README.md)和[浏览器准备](compare.md)构建 Wasm、桌面宿主和 `tide-agent`，在仓库根目录依次运行，避免多个原生窗口争抢输入。交互回放会打印其在 `target` 内的结果目录。

```sh
node tools/three/reference/labs.mjs all 12
node tools/three/reference/emberwatch-camp.mjs all
node tools/three/reference/emberwatch-lifetime.mjs
node tools/three/reference/emberwatch-spikes.mjs all
node tools/three/reference/emberwatch.mjs all
node tools/three/reference/emberwatch-fixed.mjs
node tools/three/reference/beacon.mjs all hunt
node tools/three/reference/beacon.mjs all rescue
node tools/three/sdk-usage.mjs
npm test --prefix packages/engine
node --test tools/three/native/*.test.mjs tools/three/reference/*.test.mjs
cargo tide verify alpha-1
```

当前分支默认复跑 B 组。仓库检查涵盖 25 个 TS 入口、234 项 SDK 测试、58 项工具测试以及 Alpha-1 验收。SDK 使用统计识别 181 个直接调用的方法或构造器，其中 105 个至少被两个入口使用。此计数无法衡量每个方法的功能完整性。
