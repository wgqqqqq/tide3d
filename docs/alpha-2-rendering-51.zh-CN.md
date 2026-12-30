# R51 · 百人追踪、普通场景增量更新与管线预热

从 `454468b` 开始，保持 [RFC v1](architecture-rfc-v1.zh-CN.md) 的单一写入方。两款现有样例共五条路线，主回放每端 9,160 步。场景桥、Rust 路网、GPU 缓存不识别港口、任务、实体数量或点灯时刻。TS 玩法没有平台分支。

![风灯港，Metal 第 1800 步](rendering-51/macos-1800.png)

## 普通场景更新

普通 Mesh 沿用 `mesh.position.x = x` 等写法。首个可见成员按当前属性验证几何、材质及处置监听。符合条件的后续对象可以复用[批次归属](../packages/three/scene-membership.js)，相机剔除、材质所有者、几何、绕序和阴影标记仍须有效。透明排序、自定义材质、蒙皮等走原有路径。材质直接赋值不能只看 `version`。

原生路径按[私有矩阵版本和着色](../packages/three/instances.js)比较行。行数、材质槽与颜色不变时，变换只传行号和场景 ID。Rust 从[当前树](../packages/native-js/src/tree/instances.rs)解析世界矩阵，复用[已提交的实例颜色](../packages/three/src/stream.rs)。行数或颜色变化会发送完整批次。手动矩阵或缺失节点保留常规同步路径。失败后不将尚未提交的行标记为有效。

| 路线 | 桥上字节 / 帧 | 减少 | B 平均命中 / 探测 | 每帧请求修改行 | CPU P50 ms | 整帧 P50 ms | 完成 FPS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [巡港](rendering-51/guard-macos.json) | 14039 → 2985 | 78.7% | 457.6 / 569.5 | 138.9 | 9.60 → 8.53 | 13.51 → 12.39 | 58.54 → 59.14 |
| [主线](rendering-51/main-macos.json) | 13809 → 4233 | 69.3% | 462.7 / 569.5 | 139.1 | 10.37 → 9.80 | 14.13 → 12.80 | 55.82 → 57.50 |

[交替对照](../tools/three/reference/material-pairs.mjs)在同一台 M4 的同一 Rust 宿主内，A 读取 R50 的 `game.js`、`identity.js`、`scene.js`、`instances.js`，B 使用本轮代码，均关闭预热。每条路线先 A、B，再 B、A，最后 B 加诊断计时。前四次的同标签指标取算术平均，诊断轮不参与计时对比。各次的玩法快照、事件、检查点、逐帧绘制数和三角形数、末帧 PNG 摘要都相同。

[首次巡港](rendering-51/guard-initial.json)与其他编译重叠，同一版本 A 的两轮完成帧率分别为 22.26、51.62，故表中巡港采用编译结束后的独立复测。两次巡港测试的实例包字节均值与末帧 PNG 相同。主线也存在系统负载波动。确定的收益是 QuickJS 到 Rust 的普通实例流量下降。上述字节不含其他接口、Rust 内部拷贝或 GPU 写入。Web 路径没有这种原生数据包。当前仍遍历场景和比较矩阵版本，Rust 仍要将常驻批次复制到暂存区再比较，CPU 开销不会按传输量同比缩减。

## 身份与交付

```ts
const flow = new NetworkFlow(road, { agents });
flow.sync(mesh);
const key = flow.keyAt(hit.instanceId);
flow.step();
const position = flow.get(key);
const save = flow.snapshot();
flow.dispose();

const restored = new NetworkFlow(road, { agents: [...agents].reverse() }, save);
const sameAgent = restored.get(key);
```

示意代码假定每个 agent 都有唯一字符串 `id`，命中来自刚同步的网格。应用持有字符串，`instanceId` 只在当前可见视图有效，数字 `agent.id` 只在当前模拟器内有效。[NetworkFlow](../packages/engine/NETWORK.md) 的位置、路权、行程、封路和步数由 Rust 管理。纯 Rust 也可用 [PersistentId](../crates/tide3d-world/src/identity.rs) 关联 ECS 实体。移除场景对象不会释放身份，销毁实体才解除绑定，复用槽位不会复活旧句柄。

- [风灯港追踪](rendering-51/tracking.json)覆盖 97 名行人和 3 辆货车。全景第 1,141 至 1,205 步，100 个不同 ID 的位置全部发生变化。`walker-16` 从近景切到全景再回近景，提交总数 44 → 100 → 45，行人槽位 10 → 15 → 14。提交数包括可能被遮挡的实例。
- [独立指针测试](rendering-51/pointer.json)在 QuickJS 注入投影位置的按下、释放和切换键，经过实际射线拾取。命中 `walker-51`，槽位 23 → 50 → 25，再命中 `truck-2`。按键轮换覆盖 100 个 ID。没有向游戏入口加测试分支。
- [封桥对照](rendering-51/routes.json)只移除桥梁输入。直通第 466 步签收，绕行第 816 步签收。第 815 步已有返程目标，仍未入库。只有指定车辆进入交接范围后才入账，切换目标、返程和重复观察均未重复入账。直通对照为纯逻辑和 WebGPU 末帧检查。
- [独立路网续档](rendering-51/restore.json)在 9 × 9 路网让 100 个具名实体全部离开观察范围，仍能逐个查询。第 420 步从 Node/Wasm 保存，在新 QuickJS 进程将声明倒序后恢复，第 820 步再交回 Wasm，运行至第 1,200 步。后两个存档与各自连续运行的对照逐字节相同，JSON 位姿最大差约为 7.11 × 10⁻¹⁵，路权冲突为零。

[全景 WebGPU](rendering-51/web-1141.png) · [全景 Metal](rendering-51/macos-1141.png) · [近景 WebGPU](rendering-51/web-1800.png) · [近景 Metal](rendering-51/macos-1800.png)

具名实体与恢复目前限单个 Rust 路网，图和初始设置必须匹配。风灯港使用两个常驻路网。完整游戏的选择、库存和订单等还需在同一步分别保存。本轮没有验证整关恢复、跨区通行或 100 个实体同时通过屏幕遮挡测试。

## GPU 管线预热

```ts
await renderer.compileAsync(scene, camera, { includeInvisible: true });
console.log(renderer.info.prewarm);
```

按需调用。默认只处理可见场景，显式选项加入隐藏子树和视锥外网格，仍遵守相机层、材质可见性与当前灯光。Rust 的 [BatchRenderer::prewarm_three](../src/app/bridge/three.rs) 复用正式光栅与阴影管线缓存，不提交画面或推进模拟。真实 GPU 测试覆盖重复预热、阴影、首次可见叠加混合以及清空后的复用。临时 HUD、透射捕获、自定义 Shader 和离屏多 Pass 等可能仍在首次使用时创建管线。切换目标格式、采样或绘制路径可能产生新组合。

[首次对照](rendering-51/pipelines.json)使用同一份归档。先预热再运行，新建渲染器后关闭预热重跑。每个宿主的 24 个检查点、1,800 帧的绘制量和末帧 PNG 哈希完全相同。无预热时在第一帧创建 3 条光栅管线，点灯时再建 1 条。有预热时开场前创建 3 条，第一帧新增 1 条，余下 1,799 帧新增 0 条。两种路径最后都保留 4 条。

| 宿主 | 开场预热 ms | 第 816 帧按需 → 预热后 ms | 全程完成 FPS 按需 → 预热后 |
| --- | ---: | ---: | ---: |
| WebGPU | 73.30 | 9.20 → 5.40 | 59.79 → 60.00 |
| Metal | 56.21 | 47.89 → 9.00 | 55.69 → 56.08 |

[编译结束后复测 Metal](rendering-51/pipelines-macos-repeat.json)，调换次序，先按需再预热。点灯帧 15.39 → 7.43 ms，预热成本 13.49 ms。完成帧率 59.98 → 60.01，整帧 P95 为 9.13 → 9.34 ms。两次均与首次同宿主的检查点、逐帧绘制量和末帧图像一致。

预热开销与正式帧分列。缓存计数无法直接测量驱动编译，整帧包含 CPU、排队和等待。本机同时有其他工作，第一组与构建重叠，系统缓存也可能跨进程保留。可复核的是新建时机与画面一致性，R50 的偶发长帧仍缺少唯一归因。

## 双端全程离屏回放

Apple M4，Chrome 159.0.8154.113 WebGPU，macOS QuickJS + Metal，three.js r188。每条路线同一个 TS 包和种子 42，640 × 400，启用阴影与 HUD，每帧一个 60 Hz 固定步。逐帧等队列完成，独立重画前缀截图。整帧从 CPU 开始计到队列完成，完成 FPS 还包含调度间隔。两者都不代表独立 GPU 时间、实际显示帧率或手机功耗。

| 样例 | 固定步 | Web 完成 FPS | Metal 完成 FPS | Web 整帧 P50 / P95 ms | Metal 整帧 P50 / P95 ms | 跨端两帧 RGB 平均差 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [风灯港](rendering-51/harbor.json) | 1800 | 60.00 | 56.08 | 4.50 / 6.80 | 9.25 / 23.75 | 0.000000 / 0.000004 |
| [风灯群岛 · 巡港](rendering-51/guard.json) | 540 | 59.64 | 58.03 | 5.95 / 9.30 | 13.22 / 22.44 | 1.117861 / 1.704846 |
| [风灯群岛 · 主线](rendering-51/main.json) | 1320 | 59.89 | 59.69 | 7.00 / 9.90 | 12.20 / 16.42 | 0.708693 / 0.663181 |
| [风灯群岛 · 狩猎](rendering-51/rpg.json) | 2750 | 59.91 | 58.57 | 6.30 / 10.20 | 12.84 / 21.17 | 1.773980 / 0.859806 |
| [风灯群岛 · 救援](rendering-51/rescue.json) | 2750 | 59.89 | 58.69 | 6.10 / 11.50 | 12.35 / 20.61 | 1.773980 / 0.858487 |

整数、任务、事件和状态转换与 QuickJS 无绘制对照一致。小数检查中最大偏差为 1.78 × 10⁻¹⁵。巡港核对 19 个检查点，星章与 12 枚金币只发一次。主线核对 7 个检查点，开闸、点灯并收集 3 枚贝壳。狩猎、救援各 9 个检查点，都达到 3 级 300 XP，分别获得 25 金币与羽饰、22 金币与铃铛。

表中 RGB 平均差分别为前缀帧和末帧的逐通道绝对差均值，范围 0 至 255。风灯港全景两端逐像素一致，末帧仅 3 个像素相差 1 级。风灯群岛[同宿主相对 R50 的 16 张 PNG](rendering-51/frames.json)逐字节一致。Web 与 Metal 之间仍有差异，单通道最大可达 239。对每张图单独取第 160 至 319 行，最大差为 1，较大差异集中在画面上下区域，能看到 HUD 字形不同。该取样不能排除其他区域的 3D 差异。

## 复核

记录中 `rev` 是测量时的父提交。R51 的未提交源码由 `engineId`、`buildId` 和输入摘要区分。首轮用仓库构建流程，其后在本地固定已编译的 release 二进制与 Wasm，复用前校验引擎及产物摘要，减少重复编译。下列命令使用仓库默认构建流程。回放须在引擎源码、Git 版本和输入保持不变时完成。

```sh
node tools/three/build.mjs
node tools/three/sdk-usage.mjs
TIDE_PREWARM=1 node tools/three/reference/harbor-replay.mjs target/r51/harbor
node tools/three/reference/harbor-pipelines.mjs target/r51/harbor
node tools/three/reference/harbor-pipelines.mjs target/r51/harbor macos
node tools/three/reference/harbor-pointer.mjs target/r51/harbor
node tools/three/reference/network-restore.mjs target/r51/identity
for route in guard main rpg rescue; do
  node tools/three/reference/beacon-replay.mjs "target/r51/$route" "$route"
done
for route in guard main; do
  node tools/three/reference/material-pairs.mjs target/r51/pairs "$route" macos scene
done
```

Rust 工作区库测试 417 项通过，另跑 15 项默认忽略的测试及 1 项独立真实 GPU 预热测试。严格 JS 套件 702 项通过，3 项外部游戏依赖未配置而跳过。43 个公开样例入口的 SDK 检查、Rust 格式、world、three、js 三个库的 Clippy 和 `cargo tide verify alpha-1` 均通过。R52 将验证自动分区、HLOD、跨区路网与实际卸载。
