# R59 · Bevy 如何把动态场景交给渲染器

本轮 Alpha-2 用《星环熔炉》辨别业务脚本、场景提取和绘制提交各自的成本。本文对照 Tide3D `46efe03` 和 [Bevy v0.20.1](https://github.com/bevyengine/bevy/releases/tag/v0.20.1) 的[固定源码](https://github.com/bevyengine/bevy/tree/a0577b5c6a7b208719dd761c5c6a7a539e472a97)，沿用 [RFC v1](architecture-rfc-v1.zh-CN.md) 的单一写入方和现有 Rust 世界。Bevy 只作架构参照。性能归因用同一 Tide3D 渲染器，先做动态回放，再选实验。

## 先确认三组画质和工作量一致

[熔炉入口](../examples/orbit-foundry/main.ts) 设置了 Bloom。R58 的 [回放驱动](../tools/agent/driver.js) 在游戏没有渲染器时另建一个，传给 [Game.render](../packages/engine/game.js)。后处理只在参数与 `game.renderer` 相同时执行。旧路径可作单独的直接绘制对照，不能与开启 Bloom 的结果混算。

[诊断驱动](../tools/agent/abc.js) 把渲染器绑定到游戏。每端均用真实的 [维修输入序列](../examples/orbit-foundry/repair.json)，种子 42，640 × 400，开启阴影，最多三帧在途。每步 1/60 秒，482 步各绘制一帧。全程无头，macOS 使用离屏 Metal，Chromium 使用 WebGPU。

- **A 完整游戏**。按 tick 把输入交给 `game.step`，再调用 `game.render`。以胜利结局和玩法状态哈希校验完整游戏。
- **B 表现回放**。单独运行完整游戏，[逐步采集](../tools/agent/state-tape.js)局部变换、灯光、材质、可见性、实例和面板像素及挂载变化。在同一入口初始化的对象上应用差量，保留材质预检、场景提取、HUD 和后处理。要求场景拓扑和资源绑定固定。初始校验和解码单列 `setupMs`，逐步写入计入帧耗时。
- **C 绘制回放**。在同一宿主和设备上先跑完整游戏，将真实的[有序渲染输入](../packages/three/src/tape.rs)录入内存。排空后创建新的 `Bridge` 与 `Targets`，独立计时 Rust 回放，实际上传资源、编码和提交。Web 由 JS 驱动 Wasm。玩法校验属于录制阶段。

[Bloom](../packages/engine/effects.js) 每帧有五次 SDK 渲染，底层还可能有阴影等 GPU pass。世界先写入带深度的半浮点目标，使用 4× MSAA。提亮、横向模糊、纵向模糊依次写入 160 × 100 的 a、b、a。最后合成世界、辉光和 HUD。C 保留资源增删、实例与材质更新、相机和每次写入的参数，避免覆盖 a 的提亮步骤。原生[相机目标](../packages/three/src/targets.rs)单独提交，[宿主](../packages/native-js/src/targets.rs)合并相邻离屏着色器命令，在最终合成前提交。Web 按次提交。

[检查脚本](../tools/three/reference/execution-abc.mjs) 逐帧核对三组的绘制数、SDK Pass 数和输入三角形总数，含后处理。C 采用回放自身的计数。实例数未单独与 SDK 比对。同端核对最终 PNG 哈希，另跑图像检查，比对第 1、100、161、201、250、300、410、470、482 帧。中间回读与主色阶段诊断留在检查轮。

计时轮单列首帧 CPU 耗时 `firstMs`。C 预录时可能已预热驱动。稳态 CPU 分布取第 31 至 482 帧，吞吐覆盖全部 482 帧，含背压和尾部排空。A 与 B 的差值受回放写入成本影响，B 与 C 的差值还包含宿主调用、打包和各自的回放开销。两个差值都不能直接归为解释器成本。

## 从 Bevy 源码看执行边界

1. **先同步身份，再提取数据。** [实体队列][sync] 处理增删和组件移除。[提取调度][schedule] 先同步实体，关闭自动应用延迟命令。[主世界暂存][swap] 在提取期间交换世界的所有权，避免整份克隆。[Extract 参数][readonly] 只读，但[资产提取][assets]可显式取得可变主世界，按资源事件转移或复制数据。延迟命令在 [Render 的 ExtractCommands][render] 阶段落地，之后才有视图准备、排队、排序、批处理和绘制。
2. **增量同步仍可能全扫。** [网格插件][mesh] 根据设备和配置选择构建路径。CPU 路径按可见性收集后[重建实例表][cpu]。GPU 路径检查[变换、边界、可见性和层等变化][changed]，合并[组件移除和资源重试][retry]，再[去重并处理同帧删后重加][remove]。源码明确说明变化查询仍扫描匹配表。[`Changed<T>`][filter] 根据变更标记筛选，不能直接替代稀疏工作队列。
3. **保留成员，按视图更新。** [DirtySpecializations][dirty] 区分离开视图、进入视图、单项变化和整视图失效。[材质队列][queue] 先移除旧项，再插入新增、变化和待重试成员。[不透明批次][opaque] 按管线、绘制函数、材质绑定和缓冲区分组，组内按网格区分。实体有[反向索引][bins]。[透明项][sorted] 仍按视图重算排序键，CPU 批处理只[合并相邻兼容项][adjacent]。最终 [DrawMesh][draw] 根据实例范围与间接参数选择直接或间接绘制。
4. **线程交接有等待点。** [默认插件][defaults] 在非 Wasm 且启用多线程的渲染构建中装配流水线。[两条容量为一的通道][pipeline] 传递同一个渲染子应用。主线程收回它、提取、交还，渲染线程更新时下一帧模拟才可与之重叠。[关闭时][shutdown] 还要处理主线程任务，防止互等。Tide3D 的 [OffscreenFrames](../packages/native-js/src/frames.rs) 约束同一 GPU 队列的在途提交，没引入第二个 CPU 执行线程。

[NativeScene](../packages/native-js/src/lib.rs) 用 `Rc<RefCell<Host>>`，同步执行 `__step` 并排空微任务。[当前依赖](../packages/native-js/Cargo.toml) 未开启 rquickjs 的 `parallel`。[Context::with][context] 在回调期持有运行时锁，[Context 跨线程实现][parallel] 受特性限制。即使将来验证独立渲染线程，也只交接 Rust 拥有的数据和资源版本。JS 对象、[借用的 TypedArray 内存][borrow]、显式世界矩阵查询、换父及拾取留在原线程。另测交接等待、拷贝量、帧延迟和停机排空。

## 三个按归因选择的实验

| 触发条件 | 可独立验证的改动 | 计数与失效条件 |
| --- | --- | --- |
| B 与 C 的差距集中在主色分类 | R59 的 [SceneSync](../packages/three/scene.js) 在原生变换树与变更守护可用时，为固定普通颜色目标保留单个活动视图的 [FrameSchedule](../packages/three/scene-frame.js)。[纯着色器后处理](../packages/three/index.js) 允许延用该计划。仅复用普通成员，逐次生成视图和调色板。 | 主色返回时记录 `frameScanned`、`frameReused`、`classifyMs`，最终合成会覆盖 `info.tide`。切换相机或目标、拓扑失效、资源释放、提交失败、特殊输出或逐对象观察回调时失效。 |
| Rust 验证在少量物体移动时仍占明显时间 | [RenderWorld::publish](../src/render_world.rs) 已记录变换版本。[update_frame](../src/render_world/frame.rs) 和 [DrawGroup::update](../src/render_world/draws.rs) 仍遍历成员。试建从槽位到成员的反向索引，按上次成功提交以来的变化更新。 | 对比实际访问行数、矩阵补丁数、索引内存和 CPU 尾帧。跳帧要累计变化，父节点运动要包含后代。拓扑重排、槽位复用或记录不全时全查，相机或阴影平面改变时重验选择。 |
| C 仍开销较大且定位到后处理编码 | [Targets::prepare](../packages/three/src/targets.rs) 每个 pass 创建 uniform 缓冲区，每次绘制创建绑定组。Bevy 的 [Bloom 中间层][bloom] 按纹理和缓冲区身份复用绑定组，[首层][first] 仍绑定当前输入。试用有界的缓冲区与绑定组缓存。 | 对比创建次数、分配字节、编码和提交时间。按实际资源代际、布局和偏移区分绑定。同一提交中的 a 两次写入须用不同参数区，测试尺寸改变、释放重建和多帧在途。 |

若主要差距出现在 A 与 B，先分测逻辑、粒子和面板绘制。每项改动单独验证，在同一设备交错运行，复核完整 A 的 CPU 分布和含排空吞吐。

## 无头复现与逻辑回归

从仓库根目录执行。诊断脚本的三个参数依次为输出目录、宿主和画质。每端先检查 A、B、C，再按 ABC、BCA、CAB 交错计时。

```sh
node tools/three/reference/execution-abc.mjs target/r59/abc-macos macos bloom
node tools/three/reference/execution-abc.mjs target/r59/abc-web web bloom
node --test packages/three/scene-target-frame.test.mjs packages/three/scene-frame.test.mjs packages/three/scene-draws.test.mjs packages/three/resource-lifetime.test.mjs
cargo test --locked -p tide3d --lib render_world
cargo test --locked -p tide3d-js --lib targets::compact
```

[sync]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_extract/src/sync_world.rs#L199-L259
[schedule]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_extract/src/extract_plugin.rs#L59-L94
[swap]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_extract/src/extract_plugin.rs#L110-L147
[readonly]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_extract/src/extract_param.rs#L51-L71
[assets]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/render_asset.rs#L293-L366
[render]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/lib.rs#L327-L369
[mesh]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_pbr/src/render/mesh.rs#L247-L309
[cpu]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_pbr/src/render/mesh.rs#L1906-L1920
[changed]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_pbr/src/render/mesh.rs#L1953-L1979
[retry]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_pbr/src/render/mesh.rs#L2027-L2062
[remove]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_pbr/src/render/mesh.rs#L2074-L2136
[filter]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_ecs/src/query/filter.rs#L930-L948
[dirty]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/camera.rs#L943-L1027
[queue]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_pbr/src/material.rs#L1239-L1295
[opaque]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_pbr/src/material.rs#L1364-L1386
[bins]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/render_phase/mod.rs#L1419-L1445
[sorted]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/render_phase/mod.rs#L1920-L1961
[adjacent]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/batching/mod.rs#L219-L244
[draw]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_pbr/src/render/mesh.rs#L4714-L4802
[defaults]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_internal/src/default_plugins.rs#L55-L57
[pipeline]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/pipelined_rendering.rs#L156-L239
[shutdown]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/pipelined_rendering.rs#L67-L83
[bloom]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_post_process/src/bloom/mod.rs#L379-L465
[first]: https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_post_process/src/bloom/mod.rs#L136-L148
[context]: https://docs.rs/rquickjs-core/0.9.0/src/rquickjs_core/context/base.rs.html#97-113
[parallel]: https://docs.rs/rquickjs-core/0.9.0/src/rquickjs_core/context/base.rs.html#141-149
[borrow]: https://docs.rs/rquickjs-core/0.9.0/src/rquickjs_core/value/typed_array.rs.html#166-177
