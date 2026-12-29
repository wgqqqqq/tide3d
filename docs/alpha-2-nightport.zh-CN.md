# Alpha-2 第十六轮 · 夜港

本轮对应[研发计划](engine-plan.zh-CN.md)的三个 P0，延续 [RFC v1](architecture-rfc-v1.zh-CN.md)。[夜港](../examples/nightport/README.md)用同一套 TypeScript 实现开船、碰撞、破障、返航和重启通行。玩家可分别切换探照灯、窗灯和航标的深度规则。美术内容全部由代码生成。

## 三端实测

Apple M4，1280 × 800，Chrome 159.0.8154.113 的 WebGL2 经 ANGLE Metal、WebGPU 使用 Apple metal-3。原生使用 release QuickJS 和 wgpu Metal 窗口。三组均用 4× MSAA 主世界目标、640 × 400 镜像相机、泛光与 ACES。探照灯无阴影。固定 60 Hz 模拟，每次回调推进一步。初始预热 65 帧，其中最后 20 帧推进世界。破障后连续移动预热 30 帧，取随后 120 个回调间隔，计入模拟、绘制和等待下一回调，不在计时窗口截图。

| 渲染端 | 共用 TS 行数 | 平台专用游戏行数 | FPS | P50 毫秒 | P95 毫秒 | 起点 RGB MAE | 移动 RGB MAE | 离港 RGB MAE |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| three.js r188 WebGL2 | 620 | 0 | 60.00 | 16.70 | 16.70 | 基准 | 基准 | 基准 |
| Tide3D WebGPU | 620 | 0 | 60.01 | 16.70 | 16.70 | 5.9611 | 5.4137 | 5.7479 |
| Tide3D macOS Metal | 620 | 0 | 101.14 | 9.58 | 12.89 | 5.9611 | 5.4137 | 5.7479 |

- 四个 TS 文件合计 603 非空行，含入口、场景、游戏逻辑和内联 GLSL，不计 SDK、构建别名、宿主和[外部测试脚本](../tools/three/reference/nightport-probe.mjs)。[原版入口](../tools/three/native/game-bundle.mjs)使用上游 WebGLRenderer。三组共用 `@tide3d/engine` 的玩法、物理、存档与后处理代码，浏览器两组共用 Wasm 模拟。Tide3D 两个发行入口的 `game.js` 逐字节相同。独立用 three.js 开发所有基础设施的成本没有测量。
- 浏览器受约 60 Hz 回调节奏限制，原生窗口的刷新和调度不同。表中 FPS 为回调数除以总时长，不能换算成 GPU 加速比，也不代表最高吞吐量。开发中另一次完整对照的原生结果为 81.43 FPS，P95 为 16.94 毫秒。表中固定采用最终代码通过完整验收的一次记录，性能有波动。浏览器内存是采样时最大渲染进程 RSS，原生是进程峰值，口径不同，不排序。
- 图像按解码后的 8 位 RGB 逐通道计算平均绝对差，范围 0–255。两种 Tide3D 宿主的 8 个航线状态与 4 个效果切换状态之间均为 0。相对原版，起点 19.322% 的像素至少一个通道偏差超过 16，拦截时为 22.981%。可见船舱、船壳和两岸背光面偏暗。不能从全图均值推出逐材质一致。水面是平面镜像加程序化扰动，未覆盖通用反射或折射。

## 三个 P0 的独立证据

[27 组专项](../tools/three/reference/material-fixture.js)在三个目标共 81 次执行。79 次达到预设像素值，2 次为 Tide3D 严格模式明确拒绝 `onBeforeCompile`，无其他失败。脚本也断言上游结果，避免三张空图被判为通过。

1. **渲染正确性**。主画布和离屏目标先渲染红色标准面与绿色实例，再对同一自定义材质切换 `depthFunc`。默认、总通过、永不通过分别得到 RGGR、GGGR、RRBR。顺序为左、右、左下、中心，B 表示黑。此前两端的 8 个非默认失败已修复。自定义材质支持 8 种比较。普通材质在 three 桥上默认使用 LessEqual，共面后画者可见，Rust 独立入口原默认不变。严格模式拒绝普通材质的其他有效深度规则、生效的逐材质环境贴图、未执行的物理属性和逐顶点 AO 近似。只有明确选用 `legacy` 才沿用旧 AO。清漆标量有量化误差时，通过 `renderer.info.warnings` 对每个材质记录一次 `CLEARCOAT_UNORM8`。
2. **PBR 材质**。同图复用、独立底色与发光图、Lambert 独立遮罩三组均为 BGBB。`emissiveMap` 支持 UV0 的 RGBA8 线性和 sRGB，允许独立 UV 变换。严格模式不接受生效的多级发光采样或不同的放大、缩小过滤。详见[材质边界](../packages/three/PBR.md)。本次扩展了实时桥参数布局，SDK 与原生执行程序需要配套构建。
3. **光照**。灯光朝左、朝右、强度为零、射程不足分别得到 GBBB、BGBB、BBBB、BBBB。Apple M4 的 [light_check](../examples/light_check.rs) 在 GPU Driven 与直接绘制下，光锥外、中心、半影、另一侧外部的红通道均为 0、169、117、0，另测硬边、衰减与重新定向。点光源与聚光灯共用 8 个槽位。拒绝聚光灯投影贴图与阴影。Rust 新增 `Lighting.spots`，完整结构体字面量需补此字段，默认构造不受影响。

[夜港入口](../examples/nightport/main.ts)在第 20 步冻结游戏，用相同开关函数验证画面有响应。下表为相对于完整帧，至少一个通道变化超过 2 的像素数。这些数值衡量开关影响范围，不能单独证明光照正确。

| 目标 | 关探照灯 | 关窗灯 | 航标总通过 | 航标永不通过 | 全部恢复 |
| --- | ---: | ---: | ---: | ---: | ---: |
| three.js | 40,856 | 211,560 | 2,585 | 10,959 | 0 |
| Tide3D Web 和 macOS 各自 | 40,930 | 210,835 | 2,610 | 11,041 | 0 |

## 玩法、世界卸载与读档

三端使用相同键盘事件与固定步。游戏逻辑从最近完成的物理步读取 `sweepSphere` 结果。独立进度由 `level.persist` 保存，`level.own` 负责区域流的资源生命周期。测试检查实际场景对象和物理扫掠。

| 阶段 | 船的 Z 坐标 | 实际结果 |
| --- | ---: | --- |
| W 推进至护栏 | -7.49 | 连续被挡 12 次，网格可见且扫掠命中 |
| E 破障 | -9.29 | 已写入进度，护栏网格移除，扫掠无命中 |
| 离港 | -47.89 | 起点单元已卸载，累计加载 18、释放 9 |
| S 倒船返回 | -0.49 | 第二次加载起点，累计加载 27、释放 18，9 个单元常驻，未复活 |
| 新进程读档后 W 直行 | -13.20 | 无需再按 E，穿过 Z = -10，拦截次数 0 |

浏览器完全关闭后使用同一临时用户目录重新启动，从 localStorage 恢复。原生重新启动 `tide-view` 复用同一临时 `TIDE_SAVE_DIR`。对照台分开保存 Web 和原版进度。曾遇到窗口遮挡导致离屏绘制，以及一次重启后按键中断，船只到达 -6.2。两轮均由断言拒收。最终两次原生进程各有 1 帧预热离屏，进入采样后均在可见 Metal 表面，读档与实际通行都通过。复跑时保持原生窗口可见并有焦点。

计时窗口第 53 个间隔跨过 Z = -24，加载及释放各 3 个单元。three.js 前一帧、当帧、后一帧为 16.6 / 16.8 / 16.6 毫秒，Web 为 16.7 / 16.7 / 16.6，macOS 为 9.07 / 12.36 / 11.21。仅有一次跨格，流送对象限于码头设备和护栏，主要建筑常驻。没有足够样本据此决定迁移世界生成器。

## 复跑

准备[宿主依赖](../tools/three/native/README.md)、上游 three.js 仓库及 Playwright。仓库根目录执行以下命令。

```sh
cargo build --release --locked -p tide3d-js --bin tide-view --bin tide-js
node tools/three/build.mjs
node tools/three/reference/material-check.mjs
cargo run --locked --example light_check
cargo run --locked --example light_check -- --direct-only
cargo test --locked -p tide3d --test three_pbr -- --ignored
node tools/three/reference/showcases.mjs nightport all
node tools/three/reference/showcases.mjs nightport gallery
python3 -m http.server 47856 --bind 127.0.0.1 --directory target/nightport/gallery
```

原始帧、状态与计时写入 `target/nightport`，可通过 `SHOWCASE_OUT` 切换目录。单端重跑可用 `node tools/three/reference/showcases.mjs nightport nightport macos`，再执行 `node tools/three/reference/showcases.mjs nightport report` 和 `gallery`。专项像素来自 `target/material-check`。对照台的左右滑块比较同一机位，效果选择固定回到起点。交互版本不含测量脚本。

本轮同时验证 30 个公开 TS 示例、238 个引擎测试、76 个参考与宿主测试、Rust 库测试和 Alpha-1 验收。接入真实项目时发现旧的 Lambert 独立发光图会阻止《求是之城》进入标题页，补齐通用材质路径后启动、天气、控制和存档回归通过。该项目仍显式选择旧版近似着色器。Hillclimb、OX Alpha 的回归不计入《夜港》的性能对比。移动端未复测。
