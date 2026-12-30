# Tide3D 快速开始

Tide3D 是面向 AI 创作的跨平台原生游戏引擎。首选 TypeScript 创作，Rust 负责独立执行。参阅[架构基线 RFC v1](architecture-rfc-v1.zh-CN.md) 和[研发计划](engine-plan.zh-CN.md)。桌面和浏览器共用同一套游戏逻辑、场景树、渲染器和着色器。可以让引擎创建窗口、管理画布和刷新时机，也可以嵌入已有的应用。

## 用 JS 或 TS 写一个跨端原生游戏

完成[宿主准备](../tools/three/native/README.md#开始)后，在引擎根目录创建项目。写 JavaScript 时用 `--lang js`。

```sh
cargo tide new ../my-game --lang ts
cd ../my-game
npm run play -- --platform desktop
```

在 `main.ts` 写场景和玩法，运行时将 `desktop` 换成 `ios`、`android` 或 `web`。移动端开发需要先启动相应模拟器。也可以在引擎根目录直接运行 `cargo tide play examples/night-watch/main.ts --platform desktop`。参阅[《灯塔值夜人》与跨端开发指南](gameplay-foundations.zh-CN.md)。

## 对比同一场景的画质、帧率和 GPU 功耗

[LUMEN](../examples/lumen/README.md) 的三幕使用同一套程序化场景。按[复跑说明](../tools/compare/lumen/README.md)在 macOS 上生成离线看板，打开 `Compare.html` 切换两个浏览器渲染器，打开 `Frames.html` 拖动分隔线，比较原版、WebGPU 与原生 Metal 的同帧画面。已有[三路结果与瓶颈分析](alpha-2-rendering-46.zh-CN.md)。

## 用一条生产线搭两种世界

试玩[《夜港 · 暴雨断航》](../examples/nightport-storm/README.md)或[《赤峡 · 沙暴前哨》](../examples/outpost/README.md)。按 H 开通绕行，F 去产地，P 保存。工厂离开画面后仍会接收补给。开发时用 [level.settlement](../packages/engine/SETTLEMENT.md) 声明配方与运力，用 [ProceduralWorld](../packages/engine/PROCEDURAL.md) 布置地形、地物与天气。

## 试玩《林火守夜》

用 `cargo tide play examples/emberwatch/main.ts --platform web` 启动，平台也可换成 `macos`。按住 W 和 E 向北采集，入夜前放置一座火塘和两座灯塔，靠近火塘按住空格迎战六波夜兽。参阅[操作与路线](../examples/emberwatch/README.md)、[用普通模型定义可保存建筑](../packages/engine/BUILDING.md)与[专项和整局验证](alpha-2-frontier.zh-CN.md)。

在《林火守夜》按 3 和 F 建尖桩，J 击打，H 修复，白天用 U 卸载与重挂。另可试玩[双桥邮差](../examples/barrier-lab/README.md)了解 GLB 与普通模型如何共用一种阻挡绑定。见[跨端回放和两组改稿](alpha-2-lifecycle.zh-CN.md)。

## 从《花铃蜂》开始

运行 `cargo tide play examples/bellbee/main.ts --platform web`，或把平台切换到 `macos`。用方向键或 WASD 在荷叶上移动，空格翻转附近花朵的开合，Z 撤销，R 重试。[三关攻略](../examples/bellbee/README.md)与[验收记录](alpha-2-systems.zh-CN.md)附带了复跑步骤。

若只想体验一个系统，先看[范围查询](../examples/overlap-lab/README.md)、[角色挂点](../examples/motion-lab/README.md)、[灯光与粒子](../examples/light-lab/README.md)或[资源切换](../examples/stream-lab/README.md)。

## 运行双关卡游戏

`cargo tide play examples/tide-vault/main.ts --platform desktop` 启动[《潮汐秘境》](tide-vault.zh-CN.md)。示例用同一个角色模型穿过两座岛，包含动画、物理机关、文字提示、音效与存档。文档还列出了独立第三方项目的验证方法。

## 复跑 Alpha-1 验收

[《灯塔快递》](../examples/alpha-1/main.ts) 用 `@tide3d/three` 创建物体，用 [`@tide3d/engine`](../packages/engine/README.md) 在相同物体上增加输入、物理、拾取与 HUD。完成[工具准备](runner.md#agent-cli--alpha-1)后，从仓库根目录启动。

```sh
cargo tide play
cargo tide simulate --headless --input examples/alpha-1/replay.json --json
cargo tide verify alpha-1
```

第一条提供本地 WebGPU 试玩。第二条使用 macOS QuickJS 做纯逻辑回放。最后一条执行 [Alpha-1 的双端验收](alpha-1.zh-CN.md)，检查材质错误与修复结果。

## 从 three.js 接入

浏览器里的 JS 和 TS 项目可以使用 [@tide3d/three 实验包](../packages/three/README.md)。在 import map 中把 `"three"` 指向 `"./tide3d-three/index.js"`，原有的 `import * as THREE from 'three'` 和 `new THREE.WebGLRenderer()` 都可以保留。Vite 项目可以按 [示例配置](../tools/three/starter/vite.config.mjs) 设置精确匹配别名，TypeScript 使用 [类型路径配置](../tools/three/starter/tsconfig.json)。

[四端 JS 宿主与验收命令](../tools/three/native/README.md) 可以把同一个 JS 或 TS 入口打包给四端。macOS 与 iOS 使用 QuickJS + Metal，Android 使用 QuickJS + Vulkan，Web 使用浏览器 JS + Wasm + WebGPU。四端复用同一份 three.js r188 场景对象实现，Rust 负责绘制、资源驻留和剔除。已接入自包含 GLB、CPU 蒙皮、PBR 参数和方向光阴影。原生端的浏览器接口仅覆盖基础事件、画布和打包资源，不提供完整 DOM 或 HTTP 请求。

```sh
npm install --prefix tools/three/native
node tools/three/native/run.mjs macos tools/three/starter/main.ts
node tools/three/native/run.mjs web tools/three/starter/main.ts
```

打开内置六个场景时省略末尾脚本路径。移动端使用 `ios` 或 `android` 参数，详见[模拟器运行步骤](../examples/mobile/JS.md)。

## 试玩《极光星门》

```sh
cargo tide run desktop aurora
cargo tide run web aurora
cargo tide build ios aurora
cargo tide build android aurora
cargo tide bench aurora
```

[关卡源码](../examples/aurora.rs)把机器人、分页星门、夜空反射和泛光放进同一个场景。按 W 一路收集六颗星晶，Shift 冲刺，空格挥手，E 重新开始。网页窄屏显示触控按钮。原生移动端在左侧拖动，右下挥手，右上重置。这个关卡需要计算蒙皮，浏览器需支持 WebGPU。构建网页后执行 `node tools/atoll.mjs --aurora`，得到可离线打开的 `target/web/aurora.html`。

![WebGPU 实际运行画面](aurora.png)

常用功能直接在 `App` 设置。`app.virtualize(root)?` 为静态模型开启分页，`app.play(hero, "Walk", 0.2)?` 切换动作并过渡 0.2 秒，`app.post = PostProcess::aces().bloom(0.4)` 给整个场景加泛光。`app.run`、`GameLoop` 和 `GameHost` 自动更新动画时间，手动录制离屏帧时可自行设置 `app.animation_time`。参见[研发计划](engine-plan.zh-CN.md)和[完整回放](aurora.md)。

## 试玩《珊瑚寻珠》

```sh
cargo tide run desktop atoll
cargo tide run web atoll
cargo tide bench horizon
```

[同一份 Rust 游戏](../examples/atoll.rs)连接自动分页地形、区域实例、1 万条独立游动的骨骼鱼、角色台阶和箱体碰撞。按 W 前进，Shift 冲刺，空格跳跃。收集六颗珍珠，穿过石门后按 E 重玩。网页右上角可以开启音效。Web 构建后运行 `node tools/atoll.mjs` 可生成单文件 `target/web/atoll.html`。

## 从一个方块开始

在引擎仓库根目录执行 `cargo tide run desktop hello`。下面是[完整的 Rust 程序](../examples/hello.rs)，默认相机、光照和动画循环由引擎提供。

```rust
use tide3d::prelude::*;

fn main() -> AppResult {
    let mut app = App::new();
    let cube = app.add(Object::cube(0xff8844));
    app.run(move |app, time| {
        app.object(cube).rotate_y(time.delta);
    })
}
```

`app.add` 返回物体句柄，`app.object(cube)` 用它来修改场景中的方块。每帧的 `time.delta` 单位是秒，`rotate_y` 参数单位是弧度。将 `cube` 构造函数换成 `sphere` 或 `torus` 即可改变形状。静态场景只需把 `app.run(...)` 换成 `app.show()`。

要开始自己的项目，先在仓库根目录创建一个独立的 Cargo 工程。它用路径依赖指向当前引擎，移动仓库后记得更新 `Cargo.toml`。

```sh
cargo tide new ../my-game
cd ../my-game
cargo run --release
```

修改生成的 `src/main.rs` 即可开发。完成[浏览器环境配置](#在浏览器运行)后，回到引擎仓库根目录执行 `cargo tide web ../my-game`，打开终端打印的地址。两端使用同一份 Rust 入口。

## 运行游戏世界

要给方块加上移动、冲刺、跳跃和方向光阴影，用 `cargo tide new ../my-trail --example game` 创建[游戏模板](../examples/starter.rs)。`app.run_fixed` 的闭包每秒执行 60 个模拟步，画面由宿主独立刷新。

[《日光小径》](expedition.md)把这些能力接进了完整的小关卡。按住 W 前进，Shift 冲刺，空格跳跃，收集六枚芯片穿过大门，E 重玩。浏览器还支持屏幕按钮。

```sh
cargo tide run desktop expedition
cargo tide run web expedition
cargo tide bench engine
```

普通动画继续用 `app.run`。对需要固定时间步的游戏，实现 `Game`，让 `fixed_update` 负责运动、触发器和输入，让 `update` 处理相机、资产发布和画面。`app.run_game(game)` 使用内置宿主，嵌入其他框架时使用 `GameLoop::advance`。

- `cargo tide run desktop frontier` 运行[飞行示例](../examples/frontier.rs)，动态回收 25 个地形分区。
- `cargo tide run desktop school` 运行[鱼群示例](../examples/school.rs)，每条鱼有独立的速度和相位。
- `cargo tide bench runtime` 使用自带资源验证定步回放、流式加载、Meshlet、遮挡和万人骨骼动画。

`app.load_crowd` 使用和 `app.load` 相同的文件与浏览器加载入口。返回的节点可以直接移动、旋转或隐藏。`app.animation_time` 以秒为单位。动画组当前要求 GPU 计算能力，采用简化顶点光照。更多细节见[运行时](runtime.md)和[研发计划](engine-plan.zh-CN.md)。

## 对照 three.js 官方示例

在仓库根目录运行 `cargo tide compare`，访问 [渲染对照台](http://127.0.0.1:8047/)。需要 Node.js 22、Web 构建环境和同级目录下的 three.js Git 仓库。可用 `THREE_DIR` 指定其他位置。对照脚本只读取固定提交的文件，无需切换 three.js 分支。安装 Playwright 和 Chrome 后运行 `cargo tide bench examples`，刷新页面查看独立实测、原始数据和差异图。完整说明见[对照方法](compare.md)。

- **花朵散布** · 在环面结上按面积选择位置，使用 `SurfaceSampler` 给 2,000 株花设置朝向，花茎和花瓣分别合批。左侧 WebGL 2，右侧 WebGPU。
- **批量提交** · 4,010 个物体共用 15 种几何体。three.js 使用静态渲染包，Tide3D 使用 `app.set_mesh_instances`，按几何体合批，自动模式对这组小批次使用直接绘制。
- **动态光照** · 两盏移动点光源照亮 100 个高细分物体。两边都复用 50 种 PBR 材质，可以对比高光、阴影面和暗部。
- **贴图立方体** · 拖动进度条，检查木纹方向、旋转姿态与缩小采样。`app.set_texture(Geometry::Box, texture)` 为所有内置方块绑定同一张贴图。
- **动态方阵** · 10,000 个实例按同一组种子运动。每 3 秒启动一次颜色扩散。双方使用不同的环境光实现，注意对比顶面和侧面。
- **实例拾取** · 移动指针给 1,000 个球体逐个着色。拖动改变视角，查看两端命中的局部实例编号。播放时旋转相机，时间轴只改变方位，复位会清空颜色。

`cargo tide bench examples` 会额外生成离线报告 `target/compare-results/advanced.html`，包含三个复杂场景的第 90、221、420 帧、可拖动的叠图、源码和实测数据。这三个 Rust 场景使用预先导出的静态几何，在运行时独立更新动画和相机。计时排除了准备和启动，原始示例代码量包含界面，Rust 场景的行数不含公共宿主。

安装好桌面构建工具后，运行 `cargo run --release --features app --example compare_native`，可在本机 GPU 上复现这九帧并与浏览器的 Tide3D 截图核对。运行 `cargo tide run desktop lights_dynamic` 可以直接打开原生窗口。

`App::new()` 默认自动选择渲染路径。一般无需配置。引擎根据设备支持、活跃批次的实例数和三角形数进行估算，切回直接绘制的阈值比进入 GPU 路径低 25%，避免在临界值附近反复切换。它不依赖每帧 GPU 回读。需要做对照实验时，可用一行代码指定模式。

```rust
app.set_render_mode(RenderMode::Direct);    // 全精度直接绘制
app.set_render_mode(RenderMode::GpuDriven); // 请求 GPU 剔除
app.set_render_mode(RenderMode::Auto);      // 恢复自动选择
```

使用 `app.render_mode()` 查看请求模式，渲染后通过 `renderer.frame_graph().path` 查看实际路径。普通实例批次不超过 512 个时，GPU 剔除、前缀扫描和写出可见 ID 在一个工作组中完成。[实现和阈值](driven.md#automatic-selection)可供进一步调优。

在 Apple Silicon 上运行 `cargo tide build ios compare` 可以构建 `TideCompare.app`。使用[四端复测脚本](compare.md#four-platform-replay)让 iOS、Android、macOS 和 Web 渲染相同的 9 个固定帧，并对比自动、直接绘制、请求 GPU 三种模式的耗时。生成的 `target/platforms/report.html` 可离线打开，支持逐像素对比和查看每轮数据。模拟器与浏览器共享 Mac 的 GPU，结果仅代表这套环境。

在 Apple Silicon 上使用 Android 37.1 arm64 模拟器时，先完成上述浏览器基准，再运行 `TIDE_ANDROID_EMULATOR=1 cargo tide build android compare`。安装 `TideCompare-emulator.apk` 后，横屏点左侧切换固定帧，中间播放或暂停，右侧切换场景。详见[模拟器配置](mobile.md#android-emulator-with-host-vulkan)和[像素核对结果](compare-android.json)。

在仓库安装好 Rust 和浏览器工具之后，可以组合使用以下命令。前两项各自下载并校验外部资源，模型仅保存在本机 `target` 子目录。

```sh
python3 tools/khronos.py
python3 tools/architecture.py
cargo tide bench architecture
cargo tide bench examples
cargo tide compare
```

[Khronos 资产报告](khronos.md) 覆盖 16 个原版 GLB 的几何、纹理、材质参数与首段动画。[Intel Sponza](architecture.md) 用原始几何和简化材质测试 405 个图元，分别比较直接绘制、逐批剔除、合并剔除和 Hi-Z 遮挡。该基准未启用原始贴图和阴影。`cargo tide bench pipeline` 额外验证[保留材质的几何簇剔除](pipeline.md)。`cargo tide bench meshlets` 单独测试同一场景的簇级视锥剔除和间接深度绘制。

## 用同一套 API 加载模型与灯光

![深海光场](lagoon.png)

安装好浏览器工具后，在引擎目录运行 `cargo tide run web lagoon --port 8045`，打开[深海光场](http://127.0.0.1:8045/lagoon.html)。也可以运行 `cargo tide run desktop lagoon`。在网页上按空格暂停，调整金属度、粗糙度和阳光强度。拖动环绕，滚轮或双指缩放，按 R 复位视角。

如需创建轻量的模型项目，在引擎仓库根目录运行下列命令。退出桌面窗口后，下一条命令会构建并预览同一份代码。

```sh
cargo tide new ../my-reef --example fish
(cd ../my-reef && cargo run --release)
cargo tide web ../my-reef --port 0
```

脚手架会带上 `assets/reef.glb`。`app.load(...).await?` 返回可操作的场景节点，同一资源键的后续调用会复用已解码的几何、材质与纹理。自带模型字节时也能用 `app.load_bytes("fish", bytes)?`。首次加载采样骨骼动画的起始姿态，鱼群示例只改变根节点的位姿。需要逐帧骨骼动画时参照[珊瑚礁示例](skinning.md)。

```rust
use tide3d::prelude::*;

fn main() -> AppResult {
    App::launch(async {
        let mut app = App::new();
        app.camera = PerspectiveCamera::new(42., 0.1, 100.).at(0., 0.3, 8.);
        app.add_light(SunLight::new(0xffeed5, 3.).from(-2., 3., 4.))?;
        let fish = app.load("assets/reef.glb").await?;
        app.run(move |app, time| {
            app.object(fish).set_rotation(0., 0.45 * time.elapsed.sin(), 0.);
        })
    })
}
```

### 一百万个实例怎样更新

`app.add_instances` 只创建一个场景节点。每个实例占 68 字节，单位变换下同一批的一百万条记录占 68 MB。还需考虑渲染器的 CPU 快照、GPU 缓冲区与渲染目标。

```rust
let metal = app.add_material(StandardMaterial::new().metallic(0.85).roughness(0.3));
let dots = app.add_instances(Geometry::Plane, 1_000_000, |i| {
    Instance::new(0x66ccff).material(metal)
        .at((i % 1000) as f32 - 500., (i / 1000) as f32 - 500., 0.)
});
app.instanced(dots).set_color_at(0, 0xff9900).set_color_at(999_999, 0x88ddff);
app.material(metal).roughness = 0.6;
```

- 深海光场包含 1,000,000 个粒子、100 个气泡、3 条鱼。每条鱼由 5 个网格图元组成，合计 1,000,115 条实例记录。材质通过每条记录中的编号索引，光照和共享材质单独更新。
- 相机静止时，鱼的根节点移动只需更新 15 条实例记录，共 1,020 字节。两批静态几何可复用 GPU 的可见列表。暂停后只改一个材质会写入 48 字节的参数，实例上传量为零。
- 执行 `cargo tide bench million` 可以复现两项 Metal 等原生后端的测试。第一项覆盖 0 到 100% 可见率，按像素对比分层与单工作组扫描。第二项核对修改首尾实例后 CPU 检查的记录数、上传量与可见列表复用。分层扫描在 M4 首轮全可见测试中改善了中位耗时，P95 却升高了。两轮共十组比较中有九组 P95 升高。引擎默认使用单工作组扫描，深海光场通过 `app.hierarchical_scan = true` 启用了分层扫描。可见列表复用默认开启。

[模型加载与生命周期](models.md) · [材质与光源](lighting.md) · [百万实例实测](million.md)

## 观察 GPU 如何绘制 65,536 个物体

![星环观测站](orbit.png)

运行 `cargo tide run web orbit --port 8043`，打开[星环观测站](http://127.0.0.1:8043/orbit.html)。拖动环绕，滚轮或双指缩放，空格暂停，R 复位。点「查看代码」可以复制方块和星环两个示例。桌面自动环绕版本用 `cargo tide run desktop orbit` 启动。

- 先把 LOD 调为「全精度」，切换「GPU 驱动」，比较直接绘制和视锥剔除。再选择 24 px，观察远处曲面如何切换到低精度网格。
- 场景按形状合批，实例数据常驻 GPU。右侧读数来自异步采样，高精度与低精度数值之和表示通过视锥测试的实例数，仍可能包含被遮挡的物体。相机运动时仍需更新相机参数。
- `App` 当前支持六种内置几何体和不透明贴图 GLB，`run` 和 `show` 面向桌面与浏览器。已有窗口的应用可以直接用 `SceneRenderer`。GLB 动画、灯塔岛与移动宿主仍有各自的接入方式。

[对象与父子层级](objects.md) · [几何资源](geometry.md) · [GPU 驱动渲染与实测](driven.md)

## 开始浮标挑战

![浮标挑战](mission.png)

在仓库根目录用稳定版 Rust 运行。`doctor` 检查本机工具链，`run desktop` 默认打开浮标挑战。

```sh
cargo tide doctor
cargo tide run desktop
```

用 **WASD 或方向键** 驾驶帆船，靠近红白相间的浮标即可收集，顺序不限。收齐三枚后驶向木栈桥，按 **R** 重新开始。完成下方的浏览器环境安装后，运行 `cargo tide run web`，打开[浮标挑战](http://127.0.0.1:8042/?mission)。点「航线回放」可以看完整路线，按方向键能随时接管。

| 目标 | 在仓库根目录执行 |
| --- | --- |
| 桌面自由航行 | `cargo tide run desktop island` |
| 桌面查看模型，文件修改后自动更新 | `cargo tide run desktop reef --watch examples/data/reef.glb` |
| 浏览器查看模型，文件修改后自动更新 | `cargo tide run web reef` |
| 构建 Android arm64 调试包 | `cargo tide build android` |
| 构建 iOS arm64 模拟器应用 | `cargo tide build ios` |
| 检查格式、测试与 Clippy | `cargo tide check` |
| 运行原生窗口、资源和 GPU 验证 | `cargo tide smoke` |

[命令行与环境配置](runner.md) · [世界与触发器](world.md) · [资源管理](resources.md) · [GPU 剔除](culling.md) · [GPU 蒙皮](skinning.md)

![在 Chrome WebGPU 上运行的珊瑚礁](reef.png)

## 查看骨骼动画

在仓库根目录运行桌面示例。拖动旋转视角，滚轮缩放，空格暂停，按 R 重置。

```sh
cargo run --release --locked --example island -- --reef
```

按下方说明启动网页后，打开[珊瑚礁](http://127.0.0.1:8042/reef.html)，可以拖动时间轴查看任意姿态。小丑鱼由 14,784 个三角形、5 节骨骼和两张 PNG 构成。模型来自仓库中的[生成脚本](../tools/reef.mjs)，可以离线重新生成。

[GLB 加载与材质接口](assets.md) · [iOS 和 Android 构建](mobile.md) · [NSH 嵌入示例](nsh.md) · [性能测试](benchmarks.md)

![在 Chrome WebGPU 上运行的灯塔岛](web-island.png)

## 在桌面运行灯塔岛

在仓库根目录执行，需要 Rust 工具链、图形桌面和兼容的 GPU。仓库里已包含场景数据。

```sh
cargo run --locked --example island
```

用 **WASD 或方向键** 把帆船开到木栈桥旁。移动方向跟随视角。按住鼠标左键拖动可绕岛旋转，滚轮缩放。靠岸成功后窗口标题会变为 Docked，按 **R** 重置，按 **Esc** 退出。小岛使用近似椭圆碰撞边界，自由航行模式下零散礁石是装饰。

## 在浏览器运行

前两行只需安装一次。最后一行在仓库根目录执行。

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
cargo tide run web island
```

用支持 WebGPU 的浏览器打开[本机灯塔岛](http://127.0.0.1:8042/)。构建产物都在 `target/web`。请通过本机 HTTP 或 HTTPS 服务访问，直接双击 HTML 文件无法加载 Wasm。

除了键鼠，也可以拖动左下角摇杆航行，在海面上拖动旋转视角，双指缩放。点击 **航线回放** 可以观看 156 步的示范航线。回放结束后按住 **←**，船会驶向黄色船锚并自动停靠。

## 验证两端一致性

浮标挑战按 60 Hz 运行，示范航线在第 63、247、509 步收集浮标，第 663 步靠岸。运行 `cargo tide smoke` 可以验证完成条件。[自动验证说明](../tools/web-parity.md)提供两端拾取时间和最终矩阵的对比命令。

自由航行保留单独的回放测试。

```sh
cargo run --locked --example island -- --replay
```

桌面窗口逐帧显示初始姿态和 156 步回放，最后输出帆船的变换矩阵。按[自动验证说明](../tools/web-parity.md)启动浏览器测试，可以比较两端的 16 个矩阵元素。航线特意停在自动靠岸范围之外，避免吸附到固定位置掩盖移动误差。

## 看代码

1. [场景核心](../crates/tide3d-core/src/lib.rs) 保留父子关系。移动帆船组时，船体、桅杆和船帆会一起更新。直接依赖 `tide3d-core` 可以在没有图形设备的环境里运行场景逻辑。
2. [渲染器](../src/render.rs) 接收可见实例，找到首尾差异，只上传这一段。示例里船的 47 个实例连续排列。移动船时上传 3,196 字节，初始全场景为 61,064 字节。这是实例缓冲区的写入量，不含相机和其他资源。
3. [共享游戏逻辑](../examples/common/game.rs) 处理 60 Hz 固定步长移动、碰撞、相机和回放。[桌面端](../examples/island.rs) 和[浏览器端](../examples/web/src/lib.rs) 分别接入窗口和画布。水面颜色和灯塔发光由[示例着色器](../examples/common/coast.wgsl)定义。
4. [NSH 适配层](../src/nsh.rs) 可以把一份静态场景快照交给宿主的 GPU 帧接口，默认关闭。下列命令无需窗口，会验证两条渲染路径并生成截图。

```sh
cargo run --locked --features nsh --example offscreen -- coast.png
```

## 当前能力与限制

- **渲染** 星环用透视相机、GPU 实例剔除与两级细节切换。灯塔岛使用方块实例批处理、正交相机和阴影。珊瑚礁使用索引三角网格、透视相机和 GGX 光照，支持不透明基础色贴图、金属度与粗糙度参数。
- **资产** 桌面查看器可以在后台读取和解码模型，加载失败会保留上一次有效版本。加载内嵌 PNG 或 8 位灰度、RGB JPEG 的二进制 glTF，可以按名称选择、混合多段动画。桌面与 WebGPU 优先使用计算着色器蒙皮，设备限制不足时自动使用 CPU。只覆盖部分 glTF 功能。three.js JSON 加载器仍只处理示例涉及的子集。
- **移动端** iPhone 16 模拟器在 iOS 18.6 上通过 Metal 显示了灯塔岛和三枚浮标。该模拟器可运行 GPU 剔除并用顶点遮罩隐藏不可见实例，缺少间接绘制能力。iOS 真机在支持所需能力时使用间接绘制。Android arm64 模拟器已通过 Vulkan 显示 Aurora 和三个对照场景，验证了触控和切回前台。两端还需真机测试。
- **性能** `sh bench/run.sh ~/workspace/three.js` 比较 Tide3D、three.js 和 Bevy 的 CPU 场景变换，并单独测量 Tide3D 离屏帧延迟。同用 WebGPU 的两组[官方示例](compare.md)另测了连续提交并等待 GPU 完成的每帧耗时，不能从中推断所有后端和场景的表现。

[返回项目首页](../README.md) · [路线与验证范围](roadmap.md)
