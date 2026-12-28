# Tide3D 研发计划

以[架构基线 RFC v1](architecture-rfc-v1.zh-CN.md) 为准。[早期讨论](architecture-direction.zh-CN.md) 留作决策背景。

## 当前交付顺序

[Alpha-1 工程任务及验收](alpha-1.zh-CN.md)记录已有基础、差距、可运行命令与限制。新增工作先标明所属阶段及通过证据。

TypeScript 通过 `@tide3d/three` 构造场景，`@tide3d/engine` 在相同对象上增加游戏能力。Rust 入口保持独立。当前先看 Agent 能否用 JS 或 TS 写出可玩的游戏，换平台只改启动参数。脚本保留业务逻辑，原生宿主无需 WebView。存量项目用于补齐通用能力。

### 近期优先级

当前处于 **Alpha-2**。每轮先说明玩家能多完成哪一步、创作者能少写哪些适配代码，再列技术改动。按下表安排阶段精力，比例用于排期，未出现严重瓶颈时把性能预算让给玩法和画面。

| 优先级 | 方向 | 精力 | 本阶段的交付与判断依据 |
| --- | --- | ---: | --- |
| P0 | 引擎核心能力与架构完整性 | 40% | 用同一关卡串起模型与动画、物理与交互、资源加载与释放、UI、音频、输入、存档及暂停恢复。重开后状态正确，旧关卡的回调和声音已清理 |
| P0 | three.js API 兼容性与开发体验 | 25% | 让 Agent 从公开 TS 入口写出可玩的游戏。核对常用 three.js 行为、类型和错误提示，记录首次运行、手动修补、平台分支与适配代码量 |
| P0 | 完整游戏运行与渲染效果 | 25% | 真实窗口能从启动玩到结算并重开。保留含 HUD 的画面，按同视角核对模型、材质、光影、粒子和后处理，标清差异与缺失 |
| P1 | 性能优化 | 10% | 只处理架构性瓶颈、严重卡顿或内存失控、启动过慢、规模增长导致的急剧退化，以及有证据支持的数量级收益 |

[架构基线](architecture-rfc-v1.zh-CN.md#1-优先级与取舍)中的 P1 存量兼容与当前 P0 通用 API 分开排期。新游戏也会用到的接口和阻断玩法的通用缺口优先。特定网页、插件或浏览器行为按需放入可选宿主。沿用 `@tide3d/three` 和 `@tide3d/engine`，Rust 核心独立。保留现有 Agent 工具、GPU Driven、大世界和跨端构建能力。

### 遇到能力缺口时

以玩家的失败步骤和最小 TS 场景立项。先读固定版本的 three.js 源码、官方示例和测试，确定应该发生什么，再用商业引擎公开文档或可合法查阅的代码核对资源归属、更新时机、性能代价和降级方式。外部设计是参考，保留 Tide3D 的两包 API 和独立 Rust 执行层。复用实现前单独检查许可证。常规修复已有契约和测试时直接验证。

每个共性缺口交付一条最小行为回归和一条真实玩法证据。区分完整支持、近似、明确跳过和未验证。下面是 [Web 和 macOS 实例与复现命令](playable-games.zh-CN.md)。

| 方向 | 已有验证 | 接下来优先验证 |
| --- | --- | --- |
| 游戏基础设施 | 原生中文面板、按钮命中、暂停静音、存档恢复 | 用同一份键鼠输入跑完整比赛，补焦点切换和存档失败反馈 |
| 渲染表现 | 清屏、第二台相机绘制带光照的场景、缩放再采样 | 为材质提供可移植的反射采样，分别对比水面、玻璃和透视裁剪。补点线着色器与雨丝 |
| 游戏世界 | 校园移动、载具、任务到重试，越野赛经过三个检查点、回放 | 验证切换任务后计时、碰撞、相机和声音的清理，覆盖无救援比赛和不同路线 |
| 开发者体验 | 原创单入口[《云港空邮》](../examples/sky-post/README.md)和两个真实项目启动器 | 用一份新 TS 玩法核对还需要哪些宿主分支，把多项目重复的适配移进 SDK |

多相机是本轮实例。先查 three.js [清屏](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/src/renderers/WebGLRenderer.js#L976-L1046)、[切换目标](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/src/renderers/WebGLRenderer.js#L2928-L2980)、[反射前后的状态恢复](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/jsm/objects/Reflector.js#L223-L255)。Unity 说明了相机写入整张目标纹理的行为。[Camera.targetTexture](https://docs.unity3d.com/6000.0/Documentation/ScriptReference/Camera-targetTexture.html) Unreal 说明平面反射会从另一视角再次渲染场景，降低分辨率仍需承担几何和绘制提交成本。[Planar Reflections](https://dev.epicgames.com/documentation/en-us/unreal-engine/planar-reflections-in-unreal-engine) 因此把「相机产出正确像素」「最后的材质正确采样」「切换视角后没有反复上传同一地形」分开验收。

### 下一项交付

以玩家能否亲手完成一局为验收目标。原创项目检验创作体验，外部游戏检验兼容性，分开报告。

1. **让玩家能开始、暂停和重开一局。** 在[《潮汐秘境》](tide-vault.zh-CN.md)上补可操作的菜单、加载反馈、暂停与恢复。焦点丢失不残留按键，恢复后计时与声音同步。通过公开 SDK 实现，游戏无需区分 Web 与 macOS。
2. **用 [Hillclimb 单人计时赛](hillclimb-play.zh-CN.md) 检查同一套能力。** 同一 TS 入口接入加载、实时转向与制动、比赛 HUD、声音、暂停、重开与结算。保留 [36 步短测](../tools/three/reference/hill.md)定位引擎问题。区分原作 UI 直接运行、宿主适配与替代实现。记录源文件改动、打包替换和宿主适配，三者分列。
3. **用真实画面核对表现。** 求是之城检查路面纹理、门廊光照和角色阴影。OX Alpha 检查多遍后处理、计分与小地图叠加。先保留可复现视角，修复能跨项目复用的缺口，再扩大回归范围。

[最近一次回放](native-extraction.zh-CN.md#hillclimb)中，Hillclimb 的赛道构建从 37.55 秒降到 10.61 秒。这段只覆盖赛道生成。下次用已构建的应用，从启动时刻开始计时，分别记录首个可见反馈、菜单可操作、赛道就绪和首次输入产生可见车辆响应的时刻。分开记录冷启动与本次会话内重开。加载过程能否响应输入、失败能否重试也要验收。端到端时间尚未验证。

**独立检验创作体验。** 给 Agent 一份简短玩法需求，只提供公开文档和空白 TS 模板。先检查首次生成能否在双端完成开始、操作、胜负和重开，再记录修补次数、人工介入、平台专用代码与到达可玩状态的时间。以后和 Unity 对照时使用同一份玩法需求、素材和交付条件。

### 日常游戏验证

默认 **Web 和 macOS**。按改动选择一条相关玩法路径，用两端相同 TS 入口验证。按[宿主准备说明](gameplay-foundations.zh-CN.md)安装依赖，分别运行下面的现有命令。

```sh
npm test --prefix packages/engine
cargo tide play examples/tide-vault/main.ts --platform web
cargo tide play examples/tide-vault/main.ts --platform desktop
```

在两端走完收集、踩机关、传送、避障与通关，核对存档恢复和重开。记录真实按键或点击、状态变化、含 HUD 的实际画面及声音输出。逻辑测试、离屏绘制和真实宿主交互分列。静音替代、音效排队、测试脚本注入和缺失的网页界面都要明确标记。未验证项保持 `untested`。

[第三方游戏](external-games.zh-CN.md)按受影响范围验证。例如 `sh tools/three/reference/desktop.sh hill both` 能检查浏览器驾驶与原生离屏车辆状态。原生菜单、实时操作和声音使用[单人计时赛](hillclimb-play.zh-CN.md)另验。保留[场景提取](native-extraction.zh-CN.md)、[材质表](material-palette.zh-CN.md)、[地形索引](native-point-index.zh-CN.md)与[堆内存](quickjs-scene-memory.zh-CN.md)基线供定位问题。

日常回归不要求三款游戏全跑、新旧版反向交叉跑分或微基准。性能问题阻断玩法时随功能修复，记录复现条件、工作量、画质与修复结果。几毫秒的波动、尾延迟精调和系统性对照留到 Beta。

日常不启动 iOS、Android 模拟器。移动专属改动、里程碑验收或明确要求时，再运行[移动专项](native-execution.zh-CN.md#复测方法)。Alpha-2 的四端同源交付要求保留，构建、模拟器和真机交互分别记录。

### 里程碑

| 阶段 | 验收目标 |
| --- | --- |
| Alpha-1 | macOS 与 Web 使用同一 TS 入口，固定步移动、碰撞、拾取、更新 HUD。以结构化诊断定位预置错误并验证修复前后状态与截图。无 GPU 环境可单独验逻辑 |
| Alpha-2 | iOS、Android 加入真实交互、NPC、任务、触控、存档和音频。分开列出模拟器和真机结果 |
| Beta | 固定工作量、画质、设备和输入做多轮对照。以 Direct 为参考验证 GPU 驱动路径，集中优化帧耗时分布、内存、功耗与尾延迟 |

下面的 Rust 示例、GPU、大世界和移动能力继续保留，作为实现基础与独立回归项目。历史实测不等同于上述阶段通过。

普通项目用 [十行以内的旋转方块](../examples/hello.rs) 入门。在同一套场景和资源 API 下，设备能力决定可用的加速路径。宿主拥有提交、呈现与回读。高级路径必须有能关闭的入口、可复现的参考结果和成本记录。

## Rust 开发者入口

先从一个闭包开始。需要时再拆分模拟、表现和资源管理。三个入口都操作同一棵场景树，使用同一套相机、材质和渲染器。

| 开发场景 | 入口 | 示例 |
| --- | --- | --- |
| 交互和动画 | `app.run` 每帧更新 | [旋转方块](../examples/hello.rs) |
| 可控制的角色 | `app.run_fixed` 每秒 60 个模拟步 | [游戏模板](../examples/starter.rs)，使用 `cargo tide new ../my-trail --example game` 创建 |
| 完整关卡 | `app.run_game` 分开处理固定步和表现，已有宿主直接驱动 `GameLoop` | [日光小径](expedition.md)，同一份游戏在原生窗口、WebGPU 画布和离屏回放运行 |

## 已有的四条技术线

[《极光星门》](aurora.md)与[自动回放](../examples/aurora_check.rs)共用关卡源代码。默认的旋转方块用法保持不变，只有需要相应能力的场景才开启几何分页和后处理。

| 方向 | 本轮入口 | 已验证的范围 | 下一步和验收方式 |
| --- | --- | --- | --- |
| [虚拟化几何](virtual-geometry.md) | `app.virtualize(root)?` | 普通静态索引网格按图元生成粗层，CPU 选页并在分帧上传后整页切换。珊瑚礁 5 页共 439,136 字节，16 KiB 预算下 27 帧完成，精细层与直接渲染逐像素一致 | 离线分簇、层级误差和独立子页，先用 Sponza 跑前进、折返、缩预算和淘汰回放。记录裂缝、超预算帧数和屏幕误差 |
| [现代渲染](modern.md) | `app.post`、`app.environment`、`app.shadow_cascades` | 线性 HDR、四分之一宽高的泛光、拟合色调曲线、预过滤环境光和最多三层同心阴影。切回默认管线时回读与原图一致 | 统一角色光照与投影，按通道记录 GPU 时间、显存和整帧 P50 / P95，增加真实纹理建筑 |
| [复杂角色](characters.md) | `app.load_character`、`app.play`、`app.play_once`、`NavGrid` | 11 关节机器人使用三个片段、过渡与四方向寻路。群组共享动作，个体保留速度和相位。万人基准仍是五关节鱼群 | 支持分组重排、共享姿态、动画 LOD、近场避障。逐级扩大人形密度并对照 CPU 骨骼矩阵与帧时间 |
| [跨端产品化](platform.md) | `GameHost::new(game)` 和统一构建命令 | 共享固定步、触控、暂停和恢复。桌面、Web、iOS 与 Android 共用示例源码，构建检查与实际呈现分开记录 | 在移动真机运行相同路径，对照丢帧、重建次数和持续负载。保留模拟器冒烟测试 |

## 前一轮基线

[《珊瑚寻珠》](atoll.md)使用同一份 Rust 代码连接四个系统。角色从十亿量级的世界坐标出发，沿海底石阶收集珍珠。画面中可见的鱼群来自 1 万个独立更新的实体。

| 方向 | 已接入 | 验证与边界 |
| --- | --- | --- |
| GPU Driven 2.0 | [静态模型](pipeline.md)按图元分层剔除。[分页地形](terrain.md)按屏幕尺寸选粗细层，剔除子簇并压紧索引 | Sponza 1,222 个父节点管理 59,099 个几何簇。25 格地形的颜色绘制从 25 次降到 1 次，最高已驻留细节下四组视图与直接绘制逐像素一致。该项基准使用高度场细节层 |
| 统一区域生命周期 | [Regions](regions.md) 管理区域实体、实例槽、资源引用、过期工单和页池需求。`with_terrain` 同步地形，`transfer` 保留实体身份跨区转移 | [75 次提交](regions-report.json) 核对 491 次页回读，卸载后活动区域、可见实例、受管 CPU 字节和已发布 GPU 页均归零。保留的槽位供后续复用 |
| 万人动态角色 | [World 和调度](ecs.md) 驱动 [ActorsMut](actors.md) 更新实例、时钟和可见集。GPU 间接调度蒙皮姿态和绘制 | 1 万条五关节鱼都在运动，近景 96 条入选，姿态调度从 157 个工作组降到 2 个。测试不含人形角色、寻路或密集碰撞，近景最大通道差 6/255 |
| 游戏基础设施 | [Physics 与 SoundMixer](playground.md) 支持箱体碰撞和冲量、角色台阶、局部关节姿态过渡、立体声混音及 Web Audio 音效 | 三种帧率下逐步回放一致。刚体仅支持轴对齐箱体平移，角色可踩固定台阶。桌面音频输出由宿主提供 |

## 验证入口

```sh
cargo tide run desktop aurora
cargo tide run web aurora
cargo tide bench aurora
cargo tide build ios aurora
cargo tide build android aurora
cargo tide run desktop atoll
cargo tide run web atoll
cargo tide bench horizon
cargo tide run desktop expedition
cargo tide run web expedition
cargo tide bench engine
cargo tide bench runtime
python3 tools/architecture.py
cargo tide bench pipeline
cargo tide bench architecture
cargo tide bench meshlets
```

`bench aurora` 运行四组系统检查与综合关卡回放。`bench horizon` 依次运行 `regions`、`terrain`、`actors`、`playground` 和综合关卡回放。`bench engine` 保留上一轮基线。`bench ecs`、`bench gameplay` 和 `bench paging` 可单独运行。最后三项使用 Intel Sponza。`bench pipeline` 核对保留材质的有序索引流，`bench architecture` 测图元级路径，`bench meshlets` 测独立深度通道。三份报告的三角形数和耗时需要按各自口径比较。

[Chrome 回放](expedition-web.json)在 Apple M4 上通过实际 WebGPU 绘制，验证了通关、重置和窄屏指针操作。WebAssembly、iOS、Android、Windows、Linux 都做了库级编译检查。触摸屏和移动设备仍需真机验证。

第一轮已经验证了三条跨模块路径。

- [定步回放](runtime-report.json)在 30 Hz 和 120 Hz 下都运行 720 步，到达相同位置，复用了 25 个分区槽位。
- [动画与可见性](crowd.md)可以独立更新。静态视图命中缓存时，动画仍会推进。遮挡墙的 12 个位置均通过直接绘制对照。
- [Sponza](architecture.md) 九个视角的颜色逐像素一致。Hi-Z 比合并视锥剔除累计少提交 755,724 个颜色三角形，深度预处理仍有额外开销，默认关闭。

这些结果来自 Apple M4 的 Metal 后端。详细测量分开记录，单独的深度、姿态采样与整帧耗时不能相加作为游戏帧率。

## 第一轮并行工作与合入条件

| 线 | 这次交付 | 正确性门槛 | 要记录的成本 |
| --- | --- | --- | --- |
| A · GPU 场景与调度 | 用有依赖的渲染阶段组织现有路径。为合批场景加入当前帧保守 Hi-Z 测试 | 遮挡物移开立即可见，边缘与近裁面无漏绘，Sponza 九个机位和直接绘制逐像素相符，关闭后仍可复用可见性 | 深度预处理与颜色绘制分别计数，比较整体 P50、P95 和跳过的三角形 |
| B · 几何 | 从真实索引网格切分有界 meshlet，保存可重建的索引与包围盒，验证 GPU 细粒度选择 | 保持三角形绕序和材质边界，CPU 参考与 GPU 结果可核对，包含退化、空输入和非法索引 | 构建时间、额外字节、簇数量、过滤前后索引数 |
| C · 动态角色 | 共享骨骼和动画数据，为各个体保留独立时间状态，批处理 GPU 动画 | 异步相位、循环边界和不同速度对照 CPU，区分采样、蒙皮和真实绘制 | 分别记录角色、关节、顶点、调度、每帧传输和阻塞时间 |
| D · 流式资源与世界 | 网格分区、按距离请求、预算内驻留与逐帧发布，结合现有资产缓存 | 快速折返、负坐标、过期任务、预算不足、共享句柄和替换失败均可重复验证 | 分别记录请求、待处理、发布、淘汰、受管字节与外部持有 |

## 高级能力储备

继续保持简单场景的 API。以下工作按里程碑需要推进，已有基准可独立复跑。

1. **区域与资源**。把 CPU 生成地形的工作迁移到后台请求，给资产包、持久化和异步重访确定统一版本。让动态角色槽位随区域自动迁移。
2. **几何与渲染**。把整图元切换扩展到离线处理的分簇网格。记录可接受的屏幕误差、缺页、几何与纹理上传、阴影和整帧 P50 / P95。分别验证静态建筑和连续移动的地形。
3. **角色规模**。在稳定可见集上加入分组动作重排、共享姿态、动画 LOD 与近场交互。独立记录 CPU 行为、实例更新、GPU 采样、蒙皮和实际绘制成本。
4. **玩法与宿主**。优先补地形碰撞、坡面与动态推箱。给原生宿主增加可选音频设备适配层。在 iOS 和 Android 真机上回放触控、失焦、恢复和持续负载。
5. **长期对标**。继续以 [three.js 示例](compare.md)、[Khronos 模型](khronos.md) 和 [Sponza](architecture.md) 检验易用性和渲染质量。已接入六个官方示例。批量提交和动态光照在同一浏览器使用 WebGPU，分开记录 CPU 提交与 GPU 队列完成时间。优先排查动态光照的高细分几何和高光差异，补充角色环境光与真实纹理场景，保留代码量、像素、完整帧时间和内存对照。原生网格着色、光追、超分辨率和编辑器等扩展按实际需求接入。

## 能力与验收

| 层级 | 如何进入 | 降级路径 |
| --- | --- | --- |
| Portable | 能建立当前基础绘制管线 | 直接绘制、CPU 动画、基础材质，保留普通 App API |
| Advanced | 逐项检查计算、间接绘制、存储、纹理格式、场景布局和设备上限 | 每个特性独立关闭，优先已有 GPU 路径，再回直接绘制 |
| Ultra · 研究 | 原生扩展有明确功能探测、宿主授权和真机对照数据 | 保留相同场景输入和 Advanced 路径 |

目前已验证 1 万个五关节骨骼角色和 10 万个简单运动实体。复杂 NPC、10 万个刚体、1,000 万粒子和植被仍是独立挑战。每条结果都要说明精度、更新频率、活动数量、画面和设备。静态实例、更新时钟、实际模拟、计算蒙皮和完整绘制各自计数。只在正确性稳定且尾延迟获益的设备上考虑默认启用新路径。跨平台持续测试沿用 [现有基线](roadmap.md)，补测移动真机、休眠恢复和持续负载。
