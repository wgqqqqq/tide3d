# Alpha-2 第五十五轮 · Rust 持久绘制与独立项目验证

基线 `3ba9e9f`。见[研发计划](engine-plan.zh-CN.md)、[配对数据与构建指纹](rendering-55/paired.json)、[关卡回放](rendering-55/oil.json)和[独立创作记录](rendering-55/authoring.json)。

**普通网格的矩阵更新已由 Rust 执行。** 《最后一车灯油》未改业务代码，稳定帧不再由 QuickJS 组装这些矩阵的补丁。定频采样的 CPU 准备成本下降，连续绘制的完成耗时基本持平，P95 仍有回退。原生渲染指令缓存两次对照结果方向相反，默认关闭。

## 一、执行边界

| 状态 | 写入方与失效条件 | 实现 |
| --- | --- | --- |
| 树、实体与世界变换 | Rust 按对象身份找到当前槽位，比较槽位与最近发布的变换版本。即使中间几帧没有绘制也不会漏掉移动。 | [DrawGroup](../src/render_world/draws.rs) |
| 普通网格批次 | JS 观察顺序、成员、材质槽和线性颜色。布局变化时按批替换。原生宿主持有有序列表，解析完所有身份后才提交，稳定帧传空数组。身份缺失则清空并回退，失败后的下一帧全量恢复。 | [SDK](../packages/three/scene-draws.js) · [原生执行](../packages/native-js/src/tree/resident.rs) |
| 材质与几何 | SDK 保留已分类的简单材质和几何描述，资源所有者继续管理上传、隐藏和释放。检查直接属性修改、反向绕序、阴影标记、绘制范围和属性数组换绑。GPU 批次持有最终的顶点与实例数据。 | [分类](../packages/three/scene-membership.js) · [材质](../packages/three/scene-materials.js) · [几何](../packages/three/scene-geometry.js) |
| 绘制指令 | 每个渲染器最多一个 Direct 不透明指令列表。第二次相同布局才录制。逐项核对管线配置、视图、绑定组、缓冲句柄和绘制范围。透明绘制另走排序路径，透射及不合条件的路径不复用。 | [原生指令缓存](../src/driven/raster/commands.rs) |

创作方式保持 `scene.add(mesh)`、`mesh.position.x = x`、`renderer.render(scene, camera)`。无需标注静态对象。公开矩阵数组、手工控制的子树、复杂着色路径等按各自有效条件回到通用同步或材质路径。Web 沿用原有变换提交方式，共享材质与几何检查。Rust 独立库不引入 QuickJS 依赖。

仍在 QuickJS 的工作包括读取对象和可变材质属性、构建视图与可见集合、管理 JS 资源、HUD 和游戏回调。原生列表解决了普通批次的变换解析与执行，尚未覆盖所有场景提取、特效和命令生成。缓存只保存上次提交所需的状态，不改变 `BufferAttribute.needsUpdate` 的写入约定。

## 二、同一关卡，分开测量

Apple M4，arm64，Darwin 27.2.0，Chrome 159.0.8154.113 WebGPU 与 QuickJS + Metal。640 × 400，固定 60 步，种子 42，阴影、3D 和 HUD 开启。浏览器全程无头，Metal 离屏。工具中的 `headless: false` 启用离屏绘制，`true` 只运行逻辑。未创建游戏窗口、启动模拟器或测量显示器呈现、功耗与触控。

[采样脚本](../tools/three/reference/world-profile.mjs)在两个源码版本中各自构建同一份游戏。A 为 R54，B 为 R55。每个原生档位按 A、B、B、A 顺序执行，表中取两次各自分位数的算术平均，Web 每档各一次。包含起始帧。所有同端同档末帧 PNG 哈希与跟踪状态一致，定频每帧绘制数与三角形数的序列哈希也一致。

| 240 帧，60 Hz，含分段计时 | R54 Metal | R55 Metal | R54 Web | R55 Web |
| --- | ---: | ---: | ---: | ---: |
| 分类 P50，ms | 0.528 | 0.445 | 0.1 | 0.1 |
| 同步 P50，ms | 0.437 | 0.383 | 0.1 | 0.1 |
| 渲染调用 P50，ms | 1.551 | 1.359 | 0.5 | 0.5 |
| 帧 CPU P50，ms | 2.304 | 2.067 | 0.7 | 0.7 |
| 完成 P50，ms | 6.135 | 5.577 | 4.9 | 4.6 |
| 完成 P95，ms | 10.494 | 10.664 | 9.2 | 10.8 |

`renderMs` 包含矩阵、组批、同步和后端调用，子项不能重复相加。完成耗时从帧开始计至队列完成，包含 CPU、提交和等待。采样没有独立 GPU 时间戳。定频原生渲染调用 P50 降约 12.4%，帧 CPU 降约 10.3%。两轮样本有限，不能将减少的时间全部归因给某一个改动。

| 600 帧连续绘制，不分段 | R54 Metal | R55 Metal | R54 Web | R55 Web |
| --- | ---: | ---: | ---: | ---: |
| 帧 CPU P50，ms | 1.326 | 1.315 | 0.3 | 0.3 |
| 完成 P50，ms | 3.084 | 3.077 | 2.2 | 2.2 |
| 完成 P95，ms | 5.809 | 6.218 | 4.3 | 4.3 |

**原生 CPU 差距仍在。** 连续绘制时中位完成时间相差约 0.88 ms，CPU 相差约 1.02 ms。定频分段里原生分类和同步仍明显高于 Web。原生每帧仍需验证可变输入，渲染器并未跳过所有 QuickJS 工作。两个档位节拍、计时开销不同，不跨档直接相减。

- 普通批次的 `worldBytes` 均值从 625.37 B 降到 22 B，P50 从 624 B 降到 0，P95 从 640 B 降到 0。P99 从 696 B 升至 832 B，布局变化的代价仍在。两版变换修改行数 P50 都为 27。
- 第 240 帧保留 14 批，其中 8 批无需写入，6 批更新 28 行。分类复用 17 次，几何复用 32 次。该帧跨桥总字节从 64,107 降到 63,467，实例写入仍为 11,636 B。普通网格的零字节不能外推到所有资源、调用或 GPU 写入。
- [三种执行方式](rendering-55/modes.json)保留显式同步、原生绑定、原生绑定加静态合批。每端各 240 帧。显式同步与绑定的末帧相同，合批后绘制数中位从 55 降到 37，同端末帧与显式同步的 RGB MAE 为 0.01888。此组中 Metal 完成 P50 依次为 6.569、7.145、6.590 ms，减少搬运和绘制数没有自动换来整帧提升。

### 为什么暂不默认启用指令缓存

同一原生构建内按关、开、开、关连续跑，每次 600 帧。开启时每次录制 44 次、命中 509 次，重放 16,797 条绘制指令，末帧 PNG 一致。两次实验分属调整默认值前后的构建。完整记录在配对数据的 `priorBundleTest` 与 `runs.off1/on1/on2/off2`。

| 完成 P50，ms | 关 ① | 开 ① | 开 ② | 关 ② |
| --- | ---: | ---: | ---: | ---: |
| 第一组 | 2.997 | 3.315 | 3.324 | 2.627 |
| 最终构建 | 3.126 | 2.699 | 2.567 | 2.787 |

命中数无法预测队列完成耗时。手动设置 `TIDE_RENDER_BUNDLES=1` 可在原生侧试用。专项还校验缓冲内容原位更新、句柄替换、录制失效和释放。尚无跨设备、持续负载下的稳定收益证据。

## 三、游戏完整性

[《最后一车灯油》](../examples/last-oil/README.md)在 Web 与 macOS 各连续绘制 10,800 帧，每帧提交 1,000 名搬运工。另有原关卡行人与货车。这里统计提交量，不据此推断每名搬运工都写入屏幕像素。

| 主线，关桥再开放 | WebGPU | QuickJS + Metal |
| --- | ---: | ---: |
| 送达步 / 终态 | 8,611 / 亮灯 | 8,611 / 亮灯 |
| CPU P50 / P95，ms | 0.400 / 1.100 | 1.155 / 1.576 |
| 完成 P50 / P95，ms | 2.400 / 5.300 | 2.686 / 4.807 |
| 末帧绘制 / 三角形 | 37 / 51,454 | 37 / 51,454 |
| 最终存档 | 268,709 B | 268,709 B |

完整回放侧重正确性，期间有其他校验任务并行，性能归因使用上面的串行配对。两端主线每步一帧，直达、绕行、全封、失败和跨进程分段每 30 步绘制一帧。在 2,100、5,700、9,300 步切换进程和宿主，两个方向恢复都通过。18 次运行各自的存档 SHA-256 与 R54 相同，连续主线的检查点摘要和末态一致。双端最大位置差为 3.56 × 10⁻¹⁵ 以内，九组配对截图的最大通道误差为 1/255。以下两张图与本轮各自的主线末帧逐字节相同，沿用原文件。

| WebGPU | macOS Metal |
| --- | --- |
| ![WebGPU 亮灯](rendering-54/web-reopen.png) | ![Metal 亮灯](rendering-54/macos-reopen.png) |

[《风灯群岛》守卫回归](rendering-55/guard.json)双端 540 帧均收到巡港星章和 12 枚金币。第 230、540 步 RGB MAE 分别为 1.118、1.705，末帧局部通道差峰值 239。并发编译时 Metal 完成 P95 为 39.94 ms。单独复跑 Web / Metal 完成 P95 为 10.50 / 17.77 ms，超过 25 ms 的帧间隔分别有 2 / 7 次。逻辑完成，画面仍有局部差异，长帧仍需处理。

## 四、独立项目《星环熔炉》

[玩法与源码](../examples/orbit-foundry/README.md) · [创作时间与文件指纹](rendering-55/authoring.json) · [双端回放](rendering-55/orbit.json)

一名无历史上下文的独立 AI 作者只用公开文档、声明与 CLI 从空目录编写采矿艇游戏。作者在初稿排查 CLI 时收到改稿要求，封存初稿后才修改。过程与引擎开发并行，曾遇到 Rust 工具链选择问题和 `TIDE_ENGINE_CHANGED`，最终用同一冻结版本重跑。样本量为一，未做外部开发者、纯 three.js 或 Unity URP 对照。

- 首次 CLI 调用约 172 秒，首次逻辑成功约 285 秒，338 秒封存。初稿 327 行 TS。
- 改稿加入首次交付后断电、碰撞加倍和可选维修。原操作回放不变，`main.ts` 增 57 行、删 8 行，最终 376 行 TS。约 127 秒完成修正后的三路逻辑，175 秒完成文档和严格类型检查。没有为项目修改引擎 API。
- 作者单独核对了 24 个逻辑检查点。双端逐帧重放另核对 21 个检查点，观测到的浮点偏差小于 4 × 10⁻³¹，三组末图最大通道差为 1/255。
- Web、macOS arm64 生产构建均成功，业务代码平台分支 0 个。`game.js` 均为 434,767 B，SHA-256 为 `6692b56f0c30e84f5107b4e943d1909dfb0adb81b8dc5736b65ec4c6bfc0634b`。生产包与带回放驱动的测试包分别计算指纹。未做窗口游玩或发行签名验收。

| 输入 | 两端结果 |
| --- | --- |
| 冒险继续，392 帧 | 第 340 步自动复电，第 380 步获胜，剩 520 步 |
| 主动维修，482 帧 | 维修锁定 90 步，第 251 步恢复移动，第 470 步获胜，剩 1,150 步 |
| 超时，1,811 帧 | 第 1,800 步失败，第 1,810 步重开，计时恢复 1,800 步 |

| WebGPU | macOS Metal |
| --- | --- |
| ![WebGPU 维修路线](rendering-55/web-repair.png) | ![Metal 维修路线](rendering-55/macos-repair.png) |

## 五、复现与测试

Rust 工作区库测试通过 437 项，另跑 16 项默认忽略的专项。格式检查、主库及 world、three、js 的 Clippy、SDK 使用与类型检查、生产包边界、Alpha-1 均通过。严格 JS 测试 749 项通过，3 项依赖外部游戏检出的用例跳过。使用 [Agent CLI 环境](runner.md)，在两个检出中放入同一份 `world-profile.mjs`。配对时预建并按哈希固定两个版本的 release 宿主与 Wasm，使用同一个 three.js r188 输入。

```sh
node tools/three/build.mjs
node tools/three/sdk-usage.mjs
node tools/three/reference/world-profile.mjs target/r55/paced macos paced
node tools/three/reference/world-profile.mjs target/r55/continuous macos continuous
node tools/three/reference/world-profile.mjs target/r55/web-paced web paced
node tools/three/reference/world-profile.mjs target/r55/web-continuous web continuous
TIDE_RENDER_BUNDLES=1 node tools/three/reference/world-profile.mjs target/r55/bundle macos continuous
node tools/three/reference/oil-profile.mjs target/r55/modes
node tools/three/reference/oil-replay.mjs
node tools/three/reference/orbit-replay.mjs
node tools/three/reference/beacon-replay.mjs target/r55/guard guard
cargo test --locked --workspace --lib
cargo test --locked -p tide3d -p tide3d-js -p tide3d-three --lib -- --ignored --test-threads=1
cargo tide verify alpha-1
cargo tide build --platform web examples/orbit-foundry/main.ts
cargo tide build --platform macos examples/orbit-foundry/main.ts
```
