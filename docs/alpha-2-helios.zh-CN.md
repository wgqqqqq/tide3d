# Alpha-2 第十五轮 · 日冕航线与原生着色器

[正式计划](engine-plan.zh-CN.md) · [飞行说明](../examples/helios-drift/README.md) · [材质契约](../packages/three/README.md) · [像素检查](../tools/three/reference/material-check.mjs) · [实测脚本](../tools/three/reference/showcases.mjs)

本轮按三个 P0 推进。优先验证一个很具体的承诺。同一个 ShaderMaterial 从离屏目标切到主画布，或在旁边加一个标准材质物体，实例的颜色、形变、遮挡关系都应该保留。渲染器无法正确执行的已知功能需要明确报告。

## 1. 统一原生 Shader 管线

- `@tide3d/three` 继续使用 `Scene`、`Mesh`、`InstancedMesh`、`ShaderMaterial` 和 `renderer.render(scene, camera)`。默认 `shaderPolicy = 'strict'`。已有工程可显式选择 `'legacy'` 近似模式，并从 `renderer.info.tide.shaderPolicy` 观察实际选择。
- [场景提取](../packages/three/scene.js)复用同一次场景树遍历与可见性结果，将自定义网格交给[同一套输入布局和 GLSL 转换](../packages/three/targets.js)。Rust 通过 Naga 编译顶点与片元着色器。主画布、混合相机目标和独立后处理按目标格式与采样数缓存管线。原生核心只接收额外颜色绘制指令，仍可脱离 JS 构建。
- [Rust 光栅阶段](../src/driven.rs)在标准不透明批次后绘制自定义不透明网格，复用深度，恢复管线和相机，最后在标准透明批次后绘制自定义透明网格。标准材质保留 GPU Driven 快速路径。自定义网格当前按绘制命令提交，未接入全局透明排序、阴影投射与间接剔除。
- 已覆盖实例属性和重复间隔、实例颜色、实例宏、顶点与实例编号、mat4 数组、向量数组、屏幕坐标原点、Y 导数及简单条件声明。设置 `attribute.needsUpdate = true` 使属性变化生效，修改宏后设置 `material.needsUpdate = true`。顶点变形可能越出包围体时请提供保守边界或关闭自动视锥剔除。
- 未支持任意 `onBeforeCompile` 字符串补丁、RawShaderMaterial、完整 WebGL 内建块、任意预处理器语法或自定义骨骼管线。现有《求是之城》交互回归显式选择旧版近似路径，启动时会提示跳过编译钩子。OX Alpha 保持默认模式，简单 `#ifdef` 分支内的非活动属性不会误报缺失。两者都未修改上游源码。

### 三端专项

固定 640 × 400，使用同一份[自写场景](../tools/three/reference/material-fixture.js)。每组检查四个指定像素的 RGB 值，容差为每通道 2，编译回调另验调用次数。原生端使用 QuickJS + Metal 离屏回放。`unsupported` 单独记账，其他未预期错误和像素不符都导致非零退出。以下结果按用例计，两个 Tide3D 后端得到相同分类。

| 场景 | ccab507 每个 Tide3D 后端 | 本轮每个 Tide3D 后端 | three.js r188 |
| --- | --- | --- | --- |
| 对照、顶点波形、fwidth | 3 通过 | 3 通过 | 3 通过 |
| 实例颜色、内置实例宏 | 2 错画 | 2 通过 | 2 通过 |
| 主画布、混合离屏、矩阵数组、4× MSAA | 4 拒绝 | 4 通过 | 4 通过 |
| onBeforeCompile 片元改色 | 未执行回调却出图 | 明确拒绝 | 通过 |
| 新增双向深度遮挡 × 2、屏幕坐标 × 2、实例编号 | 未测 | 5 通过 | 5 通过 |

原十项由每端 3 项通过、3 项错画、4 项拒绝变为 9 项通过、0 项错画、1 项拒绝。扩展到 15 项后共 43 次匹配和 2 次明确拒绝。这个结果只覆盖列出的观察点，不能据此估算任意游戏的兼容率。旧版矩阵用例只检查能否提交，新版还通过第二个矩阵的位移检查数组内容。

## 2. 程序化创作基础设施

[日冕航线](../examples/helios-drift/main.ts)是一座可连续飞行的原创空中城市。条带行星、星环、太阳、云层、窗格、塔群、飞船、交通和信号环都由数学、几何与着色器生成。样例目录只有 TS 和说明文件，运行时无需美术下载。飞行、升降、六座中继环的收集与回程由游戏持有，地块复用和释放由 `streamCells` 管理。

- `streamCells(64, 3, create, release, 3761)` 保持以玩家所在格为中心的 7 × 7 区域。以格坐标计算确定性种子，负坐标向下取整。只在跨格时增删地块，创建失败时回滚本批。生成回调同步运行在 TS 层，大型异步资源继续使用既有区域加载器。
- 按 W 飞行 150 步收集首环，480 步飞至 z = −86.26，共收集三环。此时已创建 63 块、释放 14 块。按 R 返回原点，累计创建 77 块、释放 28 块，常驻 49 块，收集进度仍为 3。三端相机位置差在 1e−5 内。后面三环需要主动偏航和升高，本次自动路线未覆盖。未做建筑碰撞和跨进程存档。
- 作者代码共 **860 行 TS**，其中 847 行非空。入口 74 行、运行循环 44 行、天空 128 行、塔群 223 行、飞船 208 行、航道 183 行。含 GLSL 和注释，排除引擎、依赖与测量探针。平台分支改动 **0 行**。原版对照在构建时把 `@tide3d/three` 映射到上游 r188 的 WebGLRenderer 和核心，三者共用 `@tide3d/engine` 的地块生成和 Bloom 实现。该对照只隔离渲染器差异，不能推算单独用 three.js 手写这些辅助库要多花多少代码。Tide3D Web 和 macOS 普通交付包的 `game.js` 已逐字节核对。

## 3. 渲染正确性与现代画质

Apple M4，macOS arm64，1280 × 800。浏览器使用 Chrome 159.0.8154.113 无头模式。WebGL 2 通过 ANGLE Metal 运行，WebGPU 识别为 apple metal-3，原生为 release QuickJS + wgpu Metal 可见窗口。从第一个机位到最后一个机位没有离屏回退。三组串行采集。画面统一使用一盏方向光、环境光与半球光，4× MSAA、RGBA16F 颜色目标、线性空间指数雾、四分之一宽高的辉光、ACES 曝光 1。初稿第二盏方向光超出引擎目前的支持范围，三组一起改为环境补光。

| 环境 | 作者 TS 行数 | FPS | P50 ms | P95 ms | 进程内存观察 |
| --- | ---: | ---: | ---: | ---: | --- |
| 原版 three.js | 860 | 60.00 | 16.70 | 16.70 | 137 MiB |
| Tide3D Web | 860 | 60.00 | 16.70 | 16.80 | 156 MiB |
| Tide3D macOS | 860 | 107.68 | 8.44 | 11.70 | 124 MiB |

进入移动区间后先预热 30 帧，再记 120 个连续动画回调间隔，期间没有截图。模拟固定步 1/60 秒，测量时每次回调推进一步，实时版按经过时间积累步数。两种浏览器路径均接近 60 Hz，原生窗口约 120 Hz，回调频率不能换算成 GPU 加速倍数。浏览器内存为结束时各 renderer 进程 RSS 中最大值，未计入独立 GPU 进程。原生为整个进程的峰值 RSS，口径不同。跑分后补充了非活动条件输入过滤，用于 OX Alpha。日冕航线没有用到这种条件声明，交付包重新构建并复测启动。

| RGB 平均绝对误差，0–255 | 起点 | 首环后 | 塔群 | 第三环 | 复位 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Web 对原版 | 1.3125 | 1.4989 | 1.6651 | 2.4524 | 1.2626 |
| macOS 对原版 | 1.3125 | 1.4989 | 1.6652 | 2.4524 | 1.2626 |
| macOS 对 Web | 0.0001 | 0.0001 | 0 | 0.0001 | 0.0001 |

五个机位的塔群、天体、穿环时序和飞船位置吻合。原版与 Tide3D 的主要可见差异在座舱、金属环和背光面。第三环特写有 7.57% 的像素至少一个通道误差超过 16。HDR 目标改为线性雾后，起点平均误差从约 1.72 降至 1.31。按 B 关闭辉光时三组都有超过 32 万像素变化，恢复后与各自起点逐像素一致。B 只改变最终合成强度，不用于推算关闭后处理的性能收益。

## 复跑

同级目录需有 three.js 提交 `9f75186752b0f456519e854f49f326e368bfa956`，先按[本地宿主说明](../tools/three/native/README.md)准备工具链和 Playwright。保留可见的 Metal 窗口。结果目录为 `target/material-check` 与 `target/helios`。

```bash
node tools/three/build.mjs
cargo build --release --locked -p tide3d-js --bin tide-view --bin tide-js
node tools/three/reference/material-check.mjs
node tools/three/reference/showcases.mjs helios all
node tools/three/reference/showcases.mjs helios gallery
python3 -m http.server 47855 --bind 127.0.0.1 --directory target/helios/gallery
```

如录制期间窗口被遮挡，脚本拒绝把离屏帧算进结果。可单跑 `node tools/three/reference/showcases.mjs helios helios-drift macos`，再用 `node tools/three/reference/showcases.mjs helios report` 更新数据。单独试玩使用 `cargo tide play examples/helios-drift/main.ts --platform macos`，或将目标改为 `web`。

下一步优先用可组合材质扩展替代对生成后 GLSL 字符串的依赖，先覆盖颜色、法线和顶点位移，再验证阴影与深度预通道的一致性。补齐透明物体混排和可采样深度纹理前，继续分别报告无法执行的项目。
