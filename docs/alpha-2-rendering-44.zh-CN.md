# Alpha-2 第四十四轮第一阶段 · 相机输出与跨帧反射

[研发计划](engine-plan.zh-CN.md) · [R43](alpha-2-rendering-43.zh-CN.md) · [64 项结果](rendering-44/official.json) · [历史采样实验](rendering-44/reflection-history.json) · [可编程材质回归](rendering-44/node-surfaces.json)

本阶段选取 R43 主图误差最大的 [#61 镜面反射](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_postprocessing_ssr_mirror.html)，验证同一条渲染管线能否在相机移动后安全使用上一帧的场景颜色。**实测可以重投影，仍未证明整体画质上升。** 其余 63 个场景的两路 Tide3D 主图逐像素保持不变。

## 谁拥有数据

| 层 | 负责的状态与行为 | 如何验证 |
| --- | --- | --- |
| [节点图](../packages/three/screen-space.js) | 验证场景、镜头、节点通道与背景，描述反射输入 | 非法组合显式报错，图中不分配纹理 |
| [管线](../packages/three/pipeline.js)与[相机历史](../packages/three/camera-history.js) | 每条管线独占一组历史。上一帧只读，本帧只写。最终绘制和恢复原目标均成功后才交换 | 两条管线共享节点时互不读取。失败、零尺寸、换源及切镜后从当前帧恢复 |
| [反射执行](../packages/three/reflection-pass.js)与[着色器](../packages/three/reflection-shaders.js) | 绑定表面、深度、场景颜色与反射辐射。GPU 计算投影、遮挡和权重 | 固定最终画面，只改变上一帧，比较地面与直视区域 |
| [JS 目标布局](../packages/three/target-validation.js)、[Rust 桥](../src/app/bridge/three.rs)与[光栅器](../src/driven/raster.rs) | 桥解码单一 `CameraOutput`。屏幕、线性颜色、颜色加深度、法线加材质、反射率加深度互斥。光栅器选择着色模式，Rust 渲染器持有 GPU 资源 | 拒绝未知标签和错误附件类型。高斯、散景和反射共用布局校验 |

遵循 RFC v1。模拟步与场景写入权保持原状。Rust 没有新增 JS 或浏览器依赖。官方示例名和比较条件只出现在验收工具中。

## 创作与边界

```ts
import { RenderPipeline, pass, ssr } from '@tide3d/three/webgpu';

const mirror = ssr(pass(scene, camera));
mirror.temporal = true;
const pipeline = new RenderPipeline(renderer, mirror);
renderer.setAnimationLoop(() => pipeline.render());
```

- 普通 `ssr` 默认只用当前帧。r188 支持的 `reprojectedBeauty` 图自动请求历史。`pipeline.info.reflection` 在首帧为 `current-frame`，有历史时为 `camera-reprojection`，禁用时为 `null`。同一相机瞬移时可调用 `pipeline.resetHistory()`。停止渲染后调用 `pipeline.dispose()`。
- 当前帧命中点通过观察空间深度还原，再投影到上一相机。四个采样点按各自深度与颜色变化分别筛选，历史对入射颜色最多贡献 50%。只保留上一帧反射合成前的场景颜色和反射率加深度，避免把已合成的反射再次反馈。
- 开启后增加两张 RGBA16F 附件，768 × 512 时由 12 MiB 增至 18 MiB，仅计算六张单采样颜色纹理。复用已有绘制，无全图拷贝和逐像素 CPU 回读。未测驱动分配、帧率或功耗。
- 仍限居中透视相机与不透明表面。没有逐物体或骨骼运动矢量，同深度运动可能误采。无法还原屏幕外几何。边缘抗锯齿仍为空间近似。详见 [SDK 约束](../packages/three/README.md#screen-space-reflections)。

## 隔离历史贡献

[实验场景](../tools/three/reference/reflection-history.js)使用发光平面与金属地面。每种模式的最后一帧使用相同相机、深度和颜色。对照组关闭跨帧采样。WebGPU 与 QuickJS + Metal 离屏在 640 × 400 下的六对图像逐像素相同。

| 仅改变前一帧或切换历史 | Web 和 Metal 各自相对对照组的变化像素 | 结论 |
| --- | ---: | --- |
| 发光颜色轻微不同 | 14,762 | 地面反射采到历史，直视区域未变 |
| 再将前一帧相机横移 3 个单位 | 14,760 | 与静止镜头的历史结果相差 39 像素，RGB MAE 0.0001 |
| 显式重置 | 0 | 旧颜色未进入画面 |
| 发光面前移 1 个单位 | 0 | 深度不符的历史被拒绝 |
| 发光颜色大幅切换 | 0 | 同位置的大幅换色没有残留 |

[管线单测](../packages/three/pipeline.test.mjs)单独检查替换渲染器释放 4 个历史目标，切回普通场景再次释放 4 个，重复销毁没有额外释放事件。这是描述符生命周期检查。底层句柄另由 Rust 资源回收用例覆盖。

## 原版与双端回放

基线 `106420c`。Apple M4，macOS 27.2.1，Chrome 159.0.8154.113。原版 three.js r188 使用 48 个 WebGL 和 16 个 WebGPU 示例。摄像机、时钟与输入由[宿主适配](../tools/three/official/README.md)固定。模块映射、GUI、资源和观测代码在场景外处理。

- **逻辑**　64 个官方场景共 10,816 行业务代码，改动 0 行。三路 192/192 组指定交互通过。每个 Tide3D 宿主的 API 检查为 7 项完整、57 项近似。
- **渲染**　768 × 512，192 张主图、141 张动作图、90 张效果开关图、36 张参数图。每端 1 张主图与原版逐像素相同。综合状态仍为 64 项近似。三路看板校验 459 张图，错误 0。
- **窗口**　官方示例 Metal 64/64 使用真实窗口，全部满足 `surface=true`、`offscreenFrames=0`。历史实验和节点专项的离屏读回单列。未测移动端或长时间连续播放。

| RGB 每通道 MAE，0–255，越小越接近原版 | WebGPU，R43 → 本次 | Metal，R43 → 本次 |
| --- | ---: | ---: |
| 64 项主图等权均值 | 0.3533 → 0.3533 | 0.3542 → 0.3542 |
| #61 固定镜头 | 1.7442 → 1.7449 | 1.7459 → 1.7465 |
| #61 主图地面反射区 | 4.7036 → 4.7057 | 4.7045 → 4.7067 |
| #61 移动镜头 | 1.7333 → 1.7323 | 1.7350 → 1.7341 |
| #61 关闭反射 | 0.8145 → 0.8145 | 0.8171 → 0.8171 |

目视对照中，Tide3D 的地面倒影边缘仍有细碎的颗粒，圆台轮廓的锯齿也比原版明显。地面区域沿用看板的固定矩形 `[210, 345, 566, 473]`，包含部分机身，不能单独归因于反射着色器。

看板核验 R43 归档摘要后逐宿主比较。原版只有 #28 的 1 个像素漂移。Tide3D 只有 #61 的主图变化，Web 为 5,558 像素，Metal 为 5,590 像素。两端所有主图互比平均 MAE 为 0.0228。移动镜头只检查固定动作帧，不足以判断连续运动中的闪烁和拖影。

## 复跑与后续

Rust 四库共 324 项通过。另跑资源回收 1 项、阴影与光照 18 项、平面流 8 项、MSAA 2 项、材质和 PBR 各 1 项。格式、Clippy、严格 JS 574 项（0 跳过）、42 个 SDK 用法、严格 TS、生产包边界、HDR、节点专项与 Alpha-1 验收通过。

```sh
cargo test --workspace --lib --locked
node --test packages/three/pipeline.test.mjs packages/engine/composer.test.mjs
node tools/three/sdk-usage.mjs
node tools/three/build.mjs
cargo build --release --locked -p tide3d-js --bins
node tools/three/reference/reflection-history.mjs
node tools/three/reference/node-surfaces.mjs
node tools/three/official/web.mjs
TIDE_VIEW_FLOAT_REPLAY=1 node tools/three/official/native.mjs
OFFICIAL_NODES=target/node-surfaces node tools/three/official/report.mjs
node tools/three/official/verify.mjs
cargo tide verify alpha-1
```

如有 R43 原始图片，运行报告和验收前将 `OFFICIAL_PREVIOUS` 指向该轮含三路子目录的归档。无历史截图时仍可比较仓库记录的 MAE。后续优先用独立运动物体检验反射残留。复杂透明、材质组合和 TSL 控制流仍待后续阶段处理。
