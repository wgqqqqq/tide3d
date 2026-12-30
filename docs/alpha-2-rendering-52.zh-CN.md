# R52 · 自动分区、静态远景和跨区交通

从 `9696aae` 出发，沿用 [RFC v1](architecture-rfc-v1.zh-CN.md) 的单一写入方。**镜头可以卸载西岸建筑，模拟器仍能告诉玩家那辆油车在哪里。** [风灯港](../examples/lantern-harbor/README.md)和风灯群岛各用一份 TS 入口，无平台分支。所有回放在无窗口环境执行。

![风灯港，QuickJS + Metal 第 1800 步](rendering-52/macos-1800.png)

## 01　分区与所有权

| 职责 | 实现 | 运行边界 |
| --- | --- | --- |
| 静态索引 | Rust [PartitionIndex](../crates/tide3d-world/src/partition.rs) | 以 XZ 坐标和原点计算格子，存条目序号。视点、半径和上一份成功视图由调用方持有 |
| 挂载与卸载 | [WorldPartition](../packages/engine/WORLD-PARTITION.md) | 同格同半径直接返回。跨格收到一批变化，先构建替代项，成功后释放旧项。构建失败回滚 |
| 静态表现 | [StaticCluster](../packages/engine/HLOD.md) 与 [Rust 代理构建](../src/geometry/cluster.rs) | 近景按材质合批，远景为每格一组彩色有向盒实例。共享模板由外层持有，私有输入和生成结果分开释放 |
| 交通与观察 | [NetworkFlow](../packages/engine/NETWORK.md) 与 [Rust 路网](../crates/tide3d-world/src/network.rs) | 世界持有拓扑、实体、路权和状态。相机只改变提交哪些表现。选中目标保留字符串 ID |
| 驻留检查 | [renderer.residency()](../packages/three/README.md) | 按需统计 Rust 持有的几何、实例源缓冲和图像句柄。关闭的批次只要仍被持有就计入。无需 GPU 回读 |

一个关卡的核心调用如下。`items` 是带 `x`、`z` 的静态清单，`makeBlock` 返回拥有私有资源的 [StaticCluster 构建结果](../packages/engine/HLOD.md)。镜头和清单使用同一坐标系，模拟器先于显示层更新。

```ts
const grid = level.own(new WorldPartition({
  cellSize: 12, near: 0, far: 1, items,
  mount: cell => makeBlock(level, cell, paint),
}));
level.onTick(() => {
  flow.step(closedEdges);
  grid.update(camera.position);
});
```

[独立规模实验](rendering-52/partition-scale.json)在 Node/Wasm 和无头 QuickJS 上分别登记 10,000 个静态条目，20 轮往返。4,860 次更新只请求 81 次 Rust 规划。中心附近有 9 个近景格、16 个远景格，累计挂载和释放各 905 次，最终为零。该实验没有绘制，也没有模拟一万个角色。

## 02　固定相机，单独测 HLOD

[精度对照](../tools/three/reference/harbor-detail.mjs)用同一入口、起始种子、全景输入和三个格子。测试包只在全景请求上[强制全部使用近景](../tools/three/reference/detail-probe.js)，正常包直接取主回放归档。第 2 步核对 3 辆车、97 名行人与位置。两个宿主的[关键计数](rendering-52/detail.json)相同。

| 640 × 400 全景 | 原始几何 | HLOD | 变化 |
| --- | ---: | ---: | ---: |
| 105 件布景生成的绘制对象 | 40 | 3 | −92.5% |
| 布景三角形 | 2,200 | 1,260 | −42.7% |
| 整帧实际绘制调用 | 74 | 39 | −47.3% |
| 整帧三角形 | 21,070 | 20,130 | −4.5% |
| 几何缓冲 B | 137,904 | 77,120 | −44.1% |
| 实例源缓冲 B | 48,076 | 48,076 | 持平 |

| Metal 原始几何 | Metal HLOD |
| --- | --- |
| ![原始几何](rendering-52/near-macos.png) | ![代理几何](rendering-52/far-macos.png) |

第一版把代理展开为三角形列表，虽只需 39 次绘制，几何缓冲却增至 210,464 B。[试验记录](rendering-52/expanded-detail.json)保留独立的源码和包摘要。最终版每个保留部件由 Rust 返回 16 个矩阵值和 3 个颜色值，格内共享盒体。进出全景时近景私有几何和代理实例各按生命周期销毁。

这项对照只测绘制量、源缓冲和图像。全景原始几何与代理图的 RGB 通道平均绝对差为 0.493 / 255，3,766 个像素至少一个通道差值超过 16。地基、树冠、材质光照和阴影可见变化。默认候选为不透明纯色静态网格。贴图、变形和自定义程序需另行提供远景。相机靠近时恢复原始网格。

## 03　卸载期间的同一辆车

[主回放](rendering-52/harbor.json)中，5 组建筑落在西、中、东三格。镜头从西岸切向东岸，中区切成远景。第 24 至 44 步没有西岸建筑，承运车 `truck-0` 的车模隐藏，位置从 −7.04 米推进到 −6.21 米。第 52 步车进入中区，车模重新参与绘制。第 816 步它在东岸交付时，西岸仍未驻留。详见[分区、位置与缓冲采样](rendering-52/districts.json)。

| 开关桥输入 | 首次签收步 | 第 1,800 步东库库存 | 验证范围 |
| --- | ---: | ---: | --- |
| 始终直通 | 466 | 1 | [QuickJS 逻辑与 WebGPU 末帧](rendering-52/routes.json) |
| 第 18 步关主桥，经北桥绕行 | 816 | 1 | 两端各绘制 1,800 帧 |
| 第 18 步关两桥 | 未签收 | 0 | [QuickJS 逻辑与两端末帧](rendering-52/blocked.json) |
| 第 18 步关两桥，第 600 步仅重开主桥 | 1,069 | 1 | 两端各绘制 1,800 帧 |

| 持续双封 | 仅主桥复通 |
| --- | --- |
| ![持续封闭时灯塔熄灭](rendering-52/closed-macos.png) | ![复通并签收后灯塔亮起](rendering-52/reopen-macos.png) |

[双封对照](../tools/three/reference/harbor-closure.mjs)在第 44 步已有三车无路，直到复通前的检查点，油车 X 始终为 −6.30 米。第 610 步已没有滞留车辆。签收以承运车进入交接半径为准，换返程目标和重复观察不会多记一次。游戏持有桥梁、货物和点灯规则。底层只接收边编号，支持 `flow.step([1, 4])`、`flow.step([])` 和 `roads.path(from, to, closedEdges)`。

[追踪](rendering-52/tracking.json)在第 1,141 至 1,205 步核对了 100 个移动身份。切换视角后，`walker-27` 的紧凑槽位为 23 → 26 → 23，身份不变。选择行人的输入改到第 1,025 步，让同一人确实发生换槽。[QuickJS 指针探针](rendering-52/pointer.json)另外验证注入点击和轮换 100 个 ID。全景提交数不等于屏幕无遮挡可见数。

[独立续档](rendering-52/restore.json)让 100 个离屏实体在 9 × 9 路网上运行，封闭 9 条边。第 420 步 29 个实体无路，第 820 步全部恢复，第 1,200 步累计送达 230 次，路权违规为零。Node/Wasm → 独立 QuickJS 进程 → Node/Wasm，颠倒实体声明顺序，续档和连续运行的检查点存档字节一致，坐标最大差约 7.11 × 10⁻¹⁵。这里验证的是路网存档，整局游戏存档仍待接入。

## 04　反复装卸能否回到原值

- [真实场景](rendering-52/switches.json)每端 160 帧，西岸 → 东岸 → 全景 → 东岸，共 20 轮。每轮返回东岸都是 49 批、96,928 B 几何缓冲、2 个基础图像句柄。全景固定为 37 批、77,120 B。东岸实例源缓冲随行人变动，返回时范围为 45,832 至 45,968 B。
- [独立所有权探针](rendering-52/residency.json)每端 41 帧，20 轮装卸。几何缓冲 152 → 1,216 → 152 B，实例源缓冲 68 → 272 → 68 B。基础图像和表面图像句柄各 1 → 2 → 1。保留所有者仍能绘制，最后一个所有者释放后，批次、源缓冲和图像计数归零。
- [同步桥](../packages/three/scene.js)提交结束或失败都会放下本帧实例引用。批次移除回调报错时仍尝试释放其余节点和资源。采样不覆盖驱动内存池、排队中的命令、贴图字节、渲染目标和可见性工作区，不能由此断言系统显存立即归还。

## 05　两端无头回归

Apple M4，Chrome 159.0.8154.113 WebGPU 与 macOS QuickJS + Metal，three.js r188。种子 42，640 × 400，阴影与 HUD 开启。主回放每端 9,160 步。每个 60 Hz 固定步绘制一次，等待队列完成后再推进。整帧包含 CPU 工作与队列等待，完成 FPS 还包含调度间隔。接近 60 表示跟上目标节拍，短样本可能略超 60。截图采用独立前缀回放及末帧读回。

| 样例 | 固定步 | Web 完成 FPS | Metal 完成 FPS | Web 整帧 P50 / P95 ms | Metal 整帧 P50 / P95 ms | 跨端两帧 RGB 平均差 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [风灯港](rendering-52/harbor.json) | 1800 | 60.00 | 60.01 | 5.20 / 8.40 | 7.20 / 10.11 | 0.000000 / 0.000004 |
| [风灯群岛 · 巡港](rendering-52/guard.json) | 540 | 59.65 | 58.63 | 5.60 / 9.70 | 11.60 / 17.71 | 1.117861 / 1.704846 |
| [风灯群岛 · 主线](rendering-52/main.json) | 1320 | 59.84 | 59.71 | 6.50 / 10.10 | 11.41 / 15.62 | 0.708693 / 0.663181 |
| [风灯群岛 · 狩猎](rendering-52/rpg.json) | 2750 | 59.90 | 58.67 | 6.10 / 11.80 | 12.40 / 21.38 | 1.773980 / 0.859806 |
| [风灯群岛 · 救援](rendering-52/rescue.json) | 2750 | 59.89 | 58.58 | 6.30 / 9.70 | 12.59 / 19.74 | 1.773980 / 0.858487 |

风灯港主回放 28 个检查点与纯逻辑对照完全一致。WebGPU 和 Metal 各预热 3 条光栅管线，首帧各新增 1 条，后续 1,799 帧没有再创建。整帧超过 16.67 ms 的分别为 1 帧和 2 帧。控制组的几何与缓冲下降不能换算成同比帧率提升。

风灯群岛巡港、主线、狩猎和救援分别检查 19、7、9、9 个状态。与纯逻辑相比，整数、任务和事件一致，浮点最大偏差 1.78 × 10⁻¹⁵。7,360 帧中，WebGPU 有 34 帧、Metal 有 675 帧的整帧耗时超过 16.67 ms。Metal 最慢路线的 P95 为 21.38 ms，仍有超预算帧。

表中图像平均差取前缀和末帧的 RGB 各通道绝对差均值，范围 0 至 255。风灯港[全景 Web](rendering-52/web-1141.png) 与 [Metal](rendering-52/macos-1141.png) 每像素相同，[末帧 Web](rendering-52/web-1800.png) 与 Metal 仅 3 个像素相差 1 级。风灯群岛[同宿主相对 R51 的 16 张 PNG](rendering-52/frames.json)全部逐字节相同。Web 和 Metal 之间仍有 HUD 字形差异，单通道差值可达 239。八组各取第 160 至 319 行，最大差值不超过 1。抽样未覆盖的区域仍可能有其他差异。

## 06　范围与复核

当前静态清单和跨区路网常驻。建筑按格创建与卸载，水面、灯塔、车辆模型和公用资产由关卡持有。3 辆车每步都可查询，97 名行人使用独立步道和可见窗口。多边封闭针对单个连通图，现有单图上限为 512 节点。相互独立的区域副本和 GPU 车道没有合成一张图。远程异步流送、多级资产烘焙、完整关卡存档和万人世界仍是后续验收项。未启动任何游戏窗口、模拟器或真机，未测物理输入、显示、功耗或持续发热。

记录的 `rev` 为测量时的父提交，未提交的代码由 `engineId`、`buildId` 和输入摘要区分。按标准流程构建 release 二进制和 Wasm，重复调用时在本地校验源码与产物摘要并复用。以下命令走仓库默认构建流程。请在 macOS 上按[运行说明](runner.md)准备环境。

```sh
node tools/three/build.mjs
node tools/three/sdk-usage.mjs
TIDE_PREWARM=1 node tools/three/reference/harbor-replay.mjs target/r52/harbor
node tools/three/reference/harbor-closure.mjs target/r52/harbor
node tools/three/reference/harbor-streaming.mjs target/r52/harbor
node tools/three/reference/harbor-detail.mjs target/r52/harbor
node tools/three/reference/harbor-pointer.mjs target/r52/harbor
node tools/three/reference/partition-scale.mjs target/r52
node tools/three/reference/residency-cycle.mjs target/r52/residency.json
node tools/three/reference/network-restore.mjs target/r52/identity --multi
for route in guard main rpg rescue; do
  node tools/three/reference/beacon-replay.mjs "target/r52/$route" "$route"
done
```

Rust 工作区库测试 422 项通过，另跑默认忽略的 15 项和独立 GPU 预热测试，全部通过。严格 JS 套件通过 715 项，跳过依赖外部检出的求是之城、OX 和 Hillclimb 共 3 项。43 个公开入口的 SDK 检查、[生产包依赖边界](../tools/three/native/game.test.mjs)、Rust 格式、world、three、js 三库的 Clippy 和 `cargo tide verify alpha-1` 全部通过。
