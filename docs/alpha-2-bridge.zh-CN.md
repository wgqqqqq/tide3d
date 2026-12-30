# Alpha-2 第 37 轮 · 同步桥、SDK 入口与《折光工坊》

本阶段架构整改到此结束。[研发计划](engine-plan.zh-CN.md)的下一轮直接进入渲染对齐。基线 `3f4aa8f`。沿用 [RFC v1](architecture-rfc-v1.zh-CN.md) 的 TS 创作、Rust 独立执行和单一写入方原则。本轮没有为游戏增加专用引擎接口。

[基线、上传和窗口数据](bridge/verification.json) · [作者计时、源文件摘要和逐帧误差](bridge/prism.json) · [官方 32 项状态](bridge/official.json) · [盲测目录](../tools/three/reference/prism)

## 1　结果与决策

- 盲测中 Tide3D 初稿少 102 行，需求变更少改 33 行，游戏在 WebGPU、QuickJS + Metal 上使用相同的可玩包。两位作者都在第一次尝试时通过启动检查。样本各一人，美术和实现不同，且没有让同一作者再用 R32 重做。不能从中分离 R33–R36 的因果贡献或推断总体创作成功率。
- 对同一套原版作者的场景，宿主和渲染适配后，玩法、进度与相机可以复用。背景贴图、Sprite、透明合成、投影和字体呈现均有实测缺口。保留原版直接运行的失败记录，额外适配单独计费。
- 本轮关闭两类重复传输和释放后残留的登记项。切换几何、相机与动态 uniform 仍有成本。没有进行稳态 FPS、功耗或手机测试。

## 2　同步桥与资源所有权

[scene.js](../packages/three/scene.js) 从 2,711 行收至 729 行，[targets.js](../packages/three/targets.js) 从 1,234 行收至 233 行。主文件缩短来自职责拆分，两主文件与拆分模块合计 4,274 行，原两文件合计 3,945 行。

| 写入方 | 持有的状态和失效条件 |
| --- | --- |
| TS 作者、已安装的系统 | 作者拥有场景声明和材质编辑，模拟系统拥有已绑定对象的模拟结果。共享贴图编辑发布新版本。渲染读取已提交状态，多相机和多 Pass 不推进模拟 |
| JS 场景同步 | `scene.js` 组织遍历与批次，`scene-guard.js` 判断保留结果能否复用，`scene-geometry.js` 负责几何与实例同步，`scene-materials.js` 生成材质描述，`scene-lights.js` 编码视图、光源与投影。`scene-images.js` 区分基础图与独立表面图，`scene-resources.js` 管理批次、订阅和绘制期间延迟释放 |
| JS 离屏提交 | `targets.js` 选择路径和收集绘制对象。`target-validation.js` 校验格式，`target-shaders.js` 翻译程序，`target-resources.js` 持有当前渲染器的附件、程序、图像与缓冲句柄。`target-commands.js` 更新绘制行与实时 uniform。`texture-sampling.js` 集中处理采样标志与 Mip 数据 |
| Rust Render World | [Bridge](../packages/three/src/lib.rs) 维护批次与纹理版本的关系。批次持有图像，索引用弱引用定位共享数据。底层接收成功后才发布新版本。拒绝活跃句柄冲突，最后一个引用退出时按批次解除索引。清空后拒绝旧句柄 |
| Rust / wgpu | [Targets](../packages/three/src/targets.rs) 管理 GPU 附件和缓冲，尺寸变化替换资源。Web 渲染器各自释放，QuickJS 一次只有一个活动 GPU 视图，最后一帧编码完成后重连。设备管线可复用，在途资源由 wgpu 管理 |

### 定量检查

| 实验 | 结果 |
| --- | --- |
| 共享基础图和打包表面图，两个不同几何场景交替 32 次 | 首帧 2 张共 8 B。基线切换额外上传 64 次，本轮 0 次。几何仍刷新 32 次。静止 32 帧和仅相机移动 32 帧均只剩提交 |
| 单改 AO 强度与版本更新 | 强度变化时桥调用从 4 次降至 2 次，几何上传从 1 次降至 0 次。两张图标脏后各上传一次。预热最近邻和手工 Mip 后首画不重复传图 |
| 两个离屏目标与屏幕共用一张 2×2 图 | 冷启动共享图从两份降至一份 16 B。每轮 36 个热 Pass，新增几何、实例、纹理字节及绘制行修改均为 0。仍会传 Pass 参数。修改同源图只更新一次。两轮重建各从 8 个句柄退至 0，旧监听器不会清掉新资源 |
| Apple M4 真实 wgpu | 3 个清空周期，每周期 32 次共享、换代与移除。图像、批次索引和表面图登记归零。另做 32 轮目标从 4×4 调至 8×8，重复释放后图像和缓冲表均空。拒绝重复、失效与失败上传 |

前三项来自 [JS 桥调用计数](../packages/three/scene-cache.test.mjs)和 [Pass 测试](../packages/three/target-passes.test.mjs)，使用模拟后端。真实 GPU 测试检查 Rust 的可达资源和句柄。登记表为空不能证明驱动显存立即下降，也不能外推到所有工作负载。

## 3　SDK 入口与生产包

[入口和迁移表](../packages/engine/README.md) · [核心导出](../packages/engine/index.js) · [可选套件](../packages/engine/kits.js) · [打包测试](../tools/three/native/game.test.mjs)

```ts
import { Game, levels, ui, Inventory, Goals, GpuKernel } from '@tide3d/engine';
import { addSettlement } from '@tide3d/engine/kits';

const game = new Game({ scene, camera, systems: [levels, ui] });
```

最小程序只需要 `Game`。`level.use` 组织组件，`GpuKernel`、`Inventory`、`Goals` 保持通用。生产、物流、贸易、RPG、狩猎、路网等工具和配套类型迁移至 `/kits`，根入口无旧别名。裸 ESM 会链接所选入口的依赖，下面的裁剪结果针对生产打包。

| 探针 | 压缩 JS 字节 |
| --- | ---: |
| Game | 306,799 |
| Game + levels | 326,722 |
| Game + physics | 317,480 |
| Game + audio | 313,337 |
| Game + ui | 318,917 |
| Game + hud | 309,876 |
| Game + models | 434,346 |
| Game + levels + addSettlement | 329,634 |

Game 单符号探针在 R36 为 303,988 B，增 2,811 B，约 0.92%。单系统探针实际构造 Game。检查最终模块图、加载器和 GPU 车道着色器边界，另测独立工具、命名套件及组合入口。单独导入 Inventory 为 2,804 B，Goals 为 2,165 B，addTrade 为 5,334 B。数字不含独立 Wasm 文件。

## 4　独立创作盲测

先冻结 SDK、公开文档和宿主 `56ee134`。两个全新上下文使用分开的空游戏目录，只给同一份[创作单](../tools/three/reference/prism/brief.zh-CN.md)、公开文档与声明、黑盒启动检查。原版取 r188 文档与类型，Tide 另有两包的公开 Markdown 和声明。隔离依靠上下文、工作目录和作者约束，没有操作系统级文件沙箱。两份初稿一起提交为 `11d7271` 后才给作者同一份[变更单](../tools/three/reference/prism/change.zh-CN.md)，再封存为 `4a297da`。封存后只增加独立验收、适配和记录，未修改提交的游戏、宿主或 SDK。原生二进制与 Web Wasm 的冻结摘要已复核。

| 指标 | three.js r188 | Tide3D |
| --- | ---: | ---: |
| 首次真实 WebGPU 启动及向右移动通过 | 176.557 秒 | 171.186 秒 |
| 初稿最后一次启动检查 | 235.056 秒，第 2 次 | 275.132 秒，第 3 次 |
| 初稿原始 / 统一格式非空行 | 537 / 683 | 448 / 581 |
| 变更后原始 / 统一格式非空行 | 579 / 754 | 474 / 619 |
| 变更后首次检查 | 45.144 秒 | 34.515 秒 |
| 原始 diff | +58 / −15 | +41 / −14 |
| 格式统一后的 diff | +88 / −16 | +55 / −16 |
| 跨端作者 TS 改动 | 0 行，另需替换渲染器和 127 行 JS 适配 | 0 行，无额外适配 |

各自从发题计时点算至检查返回，含阅读、创作、构建与浏览器启动。首次通过要求严格 TS、1280×800 真 WebGPU、运行中的计时器和真实方向键位移。完整流程由独立验收运行。初稿和变更都只改一个 `main.ts`。Prettier 3.5.3，100 列，含注释，LOC 不计空行。diff 使用 `git diff --no-index --numstat`，含变动空行。统一口径初稿少 14.9%，变更后少 17.9%，变更行数 104 对 71。Tide 初稿最后一次检查反而更晚。

Tide 作者只安装 `ui`，使用 GamePanel、`game.input.pressed`、`onTick`、`save/load/restart`、StudioLighting 和 Bloom。原版自行维护计时、键盘、Canvas HUD、存储与光晕。两人都写了 AABB 解碰撞和滑墙，Tide 作者没有使用物理系统、关卡组件或玩法套件。两人均未遇到 `TIDE_MISSING_SYSTEM`，本次不能评价该提示的纠错收益。独立正反例仍测试缺系统诊断。

### 运行矩阵

同一台 Apple M4，Chrome 159 WebGPU 和 macOS QuickJS / Metal。1280×800，像素比 1，双方请求抗锯齿。真实循环做启动检查，回放接管动画循环，派发键盘事件并调用原有 60 Hz 固定步和 draw，读取 `scene.userData.trial`。单次绘制最多推进 90 步。每条路径用独立存储目录，重启进程读取持久化状态。验收不注入游戏状态。

| 路径 | 逻辑 | 渲染 | 窗口 |
| --- | --- | --- | --- |
| 原版 Web | 53 项断言通过，含尺寸与后端 | 固定上游 `three/webgpu` | 35 张 Chrome 截图 |
| 原版直接运行于 QuickJS | 两版在初始化失败 | `canvas.getContext('2d')` 不存在，宿主也未提供浏览器 WebGPU | 已打开 Metal 宿主，游戏无有效帧 |
| 原版业务 + 额外适配 | 53 项通过，35 点可观察状态与原版 Web 一致 | 改用 TideRenderer，视觉近似 | 35 张 Metal 表面截图，回放期间离屏 0 帧 |
| Tide Web 与 Tide Metal | 各 53 项通过，35 点状态逐项一致 | 两版各自可玩包哈希跨端一致 | 各 35 张，Metal 回放期间离屏 0 帧 |

初稿路线 15 点，变更路线 20 点，后者含初稿建档的 7 个重复检查点。验证初始位置、实体墙、滑动、重复触发、主动保存、读旧档、校准前出口锁定、点亮、校准、再次存取、胜负、重开、再启动确认清档及场地边界。观测状态仅含业务公开字段。一次追加清档复查中原生窗口启动后未取得首张截图，32 秒后停止该进程，原因未定。随后完整四路重跑通过，未改用离屏帧。另以无回放的两个版本各启动两个原生可玩包，设置 60 帧退出，均成功。

### 适配成本与画质

仅改模块映射仍缺 Canvas2D。接入既有 Canvas2D 扩展与局部 `arcTo` 后，遇到 `TIDE_SKY_UNSUPPORTED`，继续隔离得到 `unsupported drawable Sprite` 以及首帧重复提交错误。仅在测试目录实现 [Canvas 和存储适配](../tools/three/reference/prism/canvas-host.js)、[背景板](../tools/three/reference/prism/background.js)、[居中精灵与首帧处理](../tools/three/reference/prism/sprites.js)。系统字体替代浏览器字体，空值代表已删 JSON 档。127 个非空 JS 行含映射和单版本入口，不含原有扩展、工具及库。额外工程由验收者完成，不计入作者时长。原版 r188 渲染器在原生端仍不可用。

横向画面只在同一作者内进行。对每帧解码为 RGB8，按所有像素、所有通道取绝对差均值。浏览器和独立像素读取复核一致。保留四位小数的 `mae` 之外，结构化记录另含未舍入均值与最大通道误差。

- Tide Web 对 Metal 的均值约 0.00000134 / 255，7 对逐像素一致，其余最大单通道差 1。两端一致无法证明材质物理正确。校准后角色胸口与座台高亮重叠，透射晶体中的内部细节很难辨认。
- 原版 Web 对移植版均值 4.2217 / 255，最差为变更版胜利弹层 9.0011，32.781% 像素至少一个通道差超过 16。弹层下方光晕更弱，字重较细，设备边线和墙投影更硬。用透明合成、字体和阴影各自的探针定位，当前证据不足以归因给单一着色器。
- 两位作者使用不同美术和取景。Tide 的程序化法线、粗糙度、金属度图和带透射的发光晶体可以同时工作，原版的 Sprite 和 Canvas 图形更依赖宿主。避免用两幅不同构图的差分给画质排名。

## 5　基线与窗口回归

- Rust 库 162 + 49 + 24 + 75 = 310 项通过，严格 JS 468 项通过，均无跳过。单独打开 `live-targets` 检查真实 GPU 资源。fmt、clippy、42 个严格 TS 入口、系统类型正反例、SDK 发布清单与生产模块边界、渲染器专项、Prefab GPU、原生叠层以及 `cargo tide verify alpha-1` 通过。
- 十个常规入口重建后的可玩包与回归包所记录的作者构建摘要相同。两个持续模拟入口逐点对照相同的验证包。按既有事件语义验收，表中计数为每端各自的截图数。窗口测试检查 Chrome WebGPU 截图、原生 Metal 表面记录、PNG 尺寸和非单色内容，不能代替逐项画质验收。

| 样例 | 逻辑 | WebGPU 渲染 / 窗口 | Metal 渲染 / 表面 |
| --- | --- | ---: | ---: |
| 天穹突袭 | 通过，入场时刻差单列 | 21 / 21 | 21 / 21 |
| 风灯群岛 · 救援 | 通过，四次启动、任务与存储 | 70 / 70 | 70 / 70 |
| 角色分层与挂点 | 通过 | 10 / 10 | 10 / 10 |
| 飞行员操作台 | 通过 | 8 / 8 | 8 / 8 |
| 场景加载与卸载 | 通过 | 6 / 6 | 6 / 6 |
| 日落双港 | 通过 | 7 / 7 | 7 / 7 |
| 松岛营地 | 通过 | 12 / 12 | 12 / 12 |
| 通行与镜头 | 通过 | 8 / 8 | 8 / 8 |
| 冲量试验台 | 通过 | 9 / 9 | 9 / 9 |
| 双桥邮差 | 通过 | 11 / 11 | 11 / 11 |
| 夜港 · 暴雨断航 | 通过，两次进程状态一致 | 11 / 11 | 11 / 11 |
| 赤峡 · 沙暴前哨 | 通过，两次进程状态一致 | 11 / 11 | 11 / 11 |
| 合计 | 12 例 | 184 / 184 | 184 / 184 |

《天穹突袭》另做 8 字段 × 21 点比较，167 / 168 相同。`arena` 按落地、位置和击杀数触发。Web 采于 tick 676，`bossShield=2`，Metal 采于 660，值为 3。破盾和胜利都通过。额外逐字段全等检查有这一处差异，未修改原有断言。独立追加观测在测试驱动的 `game.onTick` 记录每次护盾值改变。第一次合跑时原生窗口停在 `hurt`，停止后分开复跑。两端均通过 21 点。Web 的 3、2、1、0 出现在 664、677、690、703 步，Metal 在 654、667、680、693 步。相对首次命中的间隔同为 0、13、26、39 步。两端入场截图分别位于首次命中后 15 和 6 步，足以解释复跑的读数差。绝对时刻仍有偏差，未证明逐步锁定。

中继电池属离屏逻辑与两个采样区检查，林火守夜属无窗口 100 轮生命周期，均通过，未计入 12 例。

## 6　R38 交付顺序

沿用[官方优先表](bridge/official.json)的编号。r188 固定 `9f7518675`，12 个执行项共 2,339 行场景模块，原版与 Tide Web、原生三方摘要相同。原版官方对照使用示例自己的 WebGL 路径，和本轮盲测的原版 WebGPU 分开。保留模块映射、时钟、资源、GUI 及 Bloom 适配，详见[官方执行器范围](../tools/three/official/README.md)。三方交互 12 / 12。Tide 两端 API 均为 7 项通过、5 项近似。所有 12 项存在像素差异，视觉和综合评级均为近似，剩余 20 项尚未验证。

| P0 | 目标与起点 | 必须增加的验收 |
| --- | --- | --- |
| 1　精灵、UV 背景与透明合成 | 新增 #19 `webgl_sprites`、#23 `webgl_points_sprites`。原版作者场景现须适配，最差帧 MAE 9.0011 | 让原始场景可直接提交背景图和 Sprite，去掉背景板、精灵替代后复跑。单独捕获遮挡、透明排序、加色、相机前 HUD、字体掩膜，分别量化字形内外误差，校准和胜利帧不得丢文字或亮部 |
| 2　多 Pass、Bloom 与折射 | #8 `webgl_rtt` 0.2344、#11 `webgl_postprocessing_unreal_bloom` 1.2354、#12 `webgl_materials_physical_transmission` 6.3222，新增 #27 `webgpu_rtt` | 用现有目标与命令模块组合 HDR、亮部提取、逐级模糊、合成及最终输出。只做一次输出变换。追踪玻璃背后移动的标记，检查同帧透射、层次和高光。对开关、次序、缩放、重开查重复上传与回收 |
| 3　多光阴影 | #7 `webgl_lights_spotlight` 0.1788，新增 #18 `webgl_shadowmap_pointlight`、#28 `webgpu_lights_dynamic` | 当前视图选择只允许一个投影源，盲测两作均只有一个投影主光。让两个独立投影灯共享遮挡物。移动、关灯、换序和回收时检查每盏灯的阴影与点光六面接缝，超预算显式报告 |
| 4　完整 PBR 路径、环境光与 Mipmap | #5 `webgl_loader_gltf` 6.3732、#9 `webgl_materials_envmaps_hdr` 1.7245、#10 `webgl_materials_physical_clearcoat` 2.5086，新增 #16 `webgl_materials_normalmap`、#17 `webgl_materials_texture_filters` | 分开录制直接光、间接漫反射、预过滤镜面和清漆法线。核验粗糙度、切线 handedness、色图与数据图各自的 Mip 语义。对地板斜视、拉远与版本更新检查闪烁、细节和重复上传 |

表内数字取官方示例 Tide Web 对原版的 RGB MAE，Metal 和动作差分见 JSON。新增目标 7 个，执行器目标覆盖 19 / 32。原有 #1–4 与 #6 作为守卫。余下 13 项 #13–15、#20–22、#24–26、#29–32 涵盖实例、动画、裁剪、地形、TSL、计算与渲染束，保留优先表位置。#27 和 #28 若被 TSL 或宿主依赖阻塞，报告缺口并用基础用例隔离，不以探针替代官方通过。

每条线保留原版、Web、Metal 的固定输入截图和变化后的截图。比较同一相机、分辨率、曝光、颜色空间和模拟时刻，记录 ROI、整图误差及来源。功能必须通过正反开关、跨端行为和资源回收，差异未消除时保留近似评级。首个里程碑是移除原版业务测试中的背景板和精灵替代，复跑两版与存档迁移。无需再开内部架构轮次。

## 7　复现

按 [Alpha-1](alpha-1.zh-CN.md)、[宿主](../tools/three/native/README.md)和[官方示例](../tools/three/official/README.md)准备依赖。使用相邻的 three.js 仓库或指定 `THREE_DIR`，可见的 macOS 桌面和支持 WebGPU 的 Chrome。运行窗口测试时不要遮挡窗口。按顺序执行。

```sh
node tools/three/build.mjs
cargo build --locked --release -p tide3d-js --bins
cargo fmt --all -- --check
cargo clippy --locked -p tide3d -p tide3d-world -p tide3d-three -p tide3d-js --lib --no-deps -- -D warnings
cargo test --locked -p tide3d -p tide3d-world -p tide3d-three -p tide3d-js --lib -- --include-ignored --test-threads=1
cargo test --locked -p tide3d-three --features live-targets --lib gpu_bridge_retires -- --ignored
node --unhandled-rejections=strict --test --test-concurrency=4 packages/engine/*.test.mjs packages/engine/test.mjs packages/three/*.test.mjs tools/three/native/game.test.mjs tools/three/reference/{trade,logistics,settlement,vault,traffic,freighters}.test.mjs examples/nightport/operations.test.mjs examples/relay-battery/relay.test.mjs tools/three/native/{model-loader,check-save}.test.mjs tools/three/reference/{targets,shader-inputs}.test.mjs
node tools/three/sdk-usage.mjs
node tools/three/renderer-test.mjs
TIDE_PREFAB_GPU=1 node --test packages/engine/prefabs.test.mjs
TIDE_OVERLAY_GPU=1 node --test tools/three/native/overlay.test.mjs
cargo tide verify alpha-1

r=tools/three/reference
for sample in motion rigging stream scene frontier clearance rigid barrier; do
  node "$r/$sample-lab.mjs"
done
node "$r/skybreak.mjs"
node "$r/beacon.mjs" all rescue
node "$r/settlement/run.mjs" outpost 100 both hire
node "$r/settlement/run.mjs" nightport-storm 100 both hire
node "$r/relay-battery.mjs"
node "$r/emberwatch-lifetime.mjs"
node tools/three/official/web.mjs
node tools/three/official/native.mjs
node tools/three/official/report.mjs

p=tools/three/reference/prism
node "$p/run.mjs" all tide-mac,port,three,tide-web
node "$p/compare.mjs"
# PRETTIER 指向 Prettier 3.5.3，默认使用 PATH
node "$p/cost.mjs"
```

结果默认写入 `target/prism`，可设 `PRISM_OUT`。单独执行 `node "$p/run.mjs" all adapter,canvas` 重现直接运行、只替换渲染器和启用 Canvas 的失败，预期非零退出。原版直接启动的诊断在 `direct/v1` 和 `direct/v2`。手动试玩用 `node "$p/play.mjs" tide-web v2`。将模式换成 `three`、`tide-mac` 或 `port` 可切换实现，`v1` 为初稿。方向键移动，空格操作，P 保存，R 清档重开。
