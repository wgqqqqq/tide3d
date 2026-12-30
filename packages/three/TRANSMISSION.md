# 透明排序与屏幕空间折射

Alpha-2 R47，参照 three.js r188。适用于 `@tide3d/three` 的内置材质、WebGPU 与原生 wgpu。透明物体按对象排序，多层折射标记为 `approximate`。材质、贴图通道和色散参数见 [PBR](PBR.md)。

```ts
import * as THREE from '@tide3d/three';

const renderer = new THREE.WebGLRenderer({ antialias: true });
await renderer.ready;
renderer.transmissionResolutionScale = 0.5;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
camera.position.z = 5;
scene.background = new THREE.Color(0xffffff);
for (const z of [-0.6, 0.6]) {
  const glass = new THREE.MeshPhysicalMaterial({
    transmission: 1, thickness: 0.25, ior: 1.5, roughness: 0.1,
    attenuationColor: 0x66ccff, attenuationDistance: 0.5,
  });
  const pane = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), glass);
  pane.position.set(z * 0.5, 0, z);
  scene.add(pane);
}
renderer.render(scene, camera);
const frame = renderer.info.tide;
if (frame) console.log(frame.transmissionBatches, frame.transmissionLayers);
```

两块玻璃应提交两批，重叠处吸收更强。切换添加顺序后，在相同镜头和深度下仍按远近合成。

## 双面透明合成

```ts
const shell = new THREE.MeshBasicMaterial({
  color: 0x63ccff,
  transparent: true,
  opacity: 0.5,
  side: THREE.DoubleSide,
});
scene.add(new THREE.Mesh(new THREE.SphereGeometry(1), shell));
renderer.render(scene, camera);
console.log(renderer.info.tide.transparentDoublePasses);
```

- 对透明双面三角网格，`forceSinglePass` 为 `false` 时按对象排序后紧邻绘制背面、正面。每次均保留材质原有的深度测试、写入与混合设置。镜像父节点只翻转该对象的剔除方向，不修改共享材质、索引或投影阴影。
- 普通内置材质的 `forceSinglePass` 默认关闭。单层叶片、布片等可将它设为 `true`，直接按原始三角形顺序绘制一次。`ShaderMaterial` 默认开启，双绘时显式改为 `false`。点、线、线框和精灵不做双绘。
- `renderer.info.tide.transparentDoublePasses` 是主颜色阶段采用双绘的提交批次数，包括透明玻璃。玻璃的折射源背面捕获另计。开启双绘会多一次面剔除和颜色绘制，内置材质每个普通双绘批次增加 6 个 f32 的视图记录，复用同一份几何、实例和 GPU 可见性结果。计数不表示最终可见物体数或完整帧开销。

## 排序与适用范围

先绘制不透明物体，再按所用的 three.js 渲染器处理透明物体。判定依据是入口类。浏览器和原生宿主上同一入口的规则相同。

| 入口 | 内置材质的主颜色绘制顺序 |
| --- | --- |
| [WebGPURenderer](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/src/renderers/common/RenderList.js#L291-L343) | `transmission > 0` 的透射对象与普通透明对象统一按对象排序。透射面可夹在两层普通透明面之间 |
| [WebGLRenderer](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/src/renderers/WebGLRenderer.js#L2004-L2014) | 先绘制透射对象，再绘制普通透明对象。每个队列单独排序 |

- 同一队列依次比较最近一层 Group 的 `renderOrder`、对象的 `renderOrder`、投影深度降序和对象 ID 升序。手动改变绘制顺序时，深度测试和深度写入仍然生效。
- WebGPU 视图同时包含两类对象时，JS 在透射分辨率记录的第三个位置写入 1，默认分辨率下每个混合视图增加 6 个 f32。Rust 在各层之间延续同一个透明队列游标，线性合并已排好序的两组绘制。普通透明物不消耗折射层数，也不增加折射纹理或绘制次数。旧记录该位置为 0，继续使用分队列语义。
- JS 用原始包围球中心计算齐次裁剪坐标的 Z，精灵取世界位置。展开线段、点和改变 drawRange 不改变排序中心。涉及多批时，每批另传 6 个 f32，包含深度和三项排序值的舍入余量。Rust 用 f64 相加后排序。该做法能区分许多落入同一个 f32 的值，不能无损保留所有 JS 数值。旧视图的零余量行仍可解码。
- `InstancedMesh` 使用整个对象的包围球。移动实例后按 three.js 的约定调用 `computeBoundingSphere()` 更新边界。GPU 独占的实例流若没有显式包围球，使用对象原点。批内实例保持原有顺序。独立渲染目标和混合 Shader 队列使用相同的组、对象、深度和 ID 规则。自定义着色器仍与内置材质分队列提交，交叉相叠的两种材质不能全局混排。实例内部的负缩放和相交网格不保证逐面次序。

## 画质与开销

- 捕获当前相机的不透明内置材质，逐层从远到近加入玻璃。最多八层，超出时保留最近七批的独立输入，其余共用最远层的背景。`transmissionBatches` 和 `transmissionLayers` 是 GPU 剔除前的提交批数和计划层数。每个材质首次启用时，`renderer.info.warnings` 记录 `TRANSMISSION_SCREEN_SPACE`。
- 每层需要一份带多级纹理的 HDR 输入。双面物体另捕获背面，开启透明混合时按背面、正面绘制，`forceSinglePass` 可关闭主画面的两次绘制。普通透明物、HUD 与自定义着色器不进入折射源。交叉网格、批内遮挡和屏外内容仍是近似，屏外出射点使用环境探针。
- `transmissionResolutionScale` 默认 1，范围 (0, 1]。宽高分别乘以系数，向下取整且最小为 1。半分辨率的像素数约为原来的四分之一，细线与色散边缘可能变淡。尺寸、采样数、捕获布局不兼容或清空渲染器时释放旧附件。没有可见透射批次时停止捕获和滤波，最多暂存一套不超过 64 MiB 逻辑纹素的附件，超过 60 次无透射绘制后释放。重用时重新绘制背景和不透明物体。
- 单面单批需要一张 RGBA16F 多级纹理，其余情况交替复用两张。1× 通过复制上层第零级保留颜色。4× 保留多采样 HDR 和深度，直接解析到下一张纹理。每次新增输入都要再生成多级纹理。以 768 × 512、4×、全分辨率和两张多级纹理估算，仅折射附件约 26 MiB，含 12 MiB 多采样颜色、6 MiB 深度、约 8 MiB 解析纹理，不含主画面、探针或驱动对齐。该估算不代表实测显存或帧率。
- 共享背景与环境的 PMREM 纹理直接按 `backgroundBlurriness` 选 GGX 层级，背景强度和旋转独立于照明。普通全景图和立方图启用模糊时使用角度高斯过滤。Basic 或 Phong 的独立反射需要清晰的源立方图，不能同时把该图用作模糊背景。未模糊的共享 HDR 全景使用常驻线性图像显示背景和捕获折射源，详见 [PBR 环境图说明](PBR.md)。

## R46 单批透射共享不透明着色

全分辨率、单个透射批次且无需背面捕获时，渲染器可以在一次不透明绘制中写入两个颜色附件（MRT）。着色结果按原精度分流到主颜色和线性 RGBA16F 折射源。主颜色沿用相机的色调映射，折射源保留显示变换前的辐亮度。后续玻璃绘制加载主颜色和深度，沿用完整 Mip 链、色散和 1× 或 4× 采样。MSAA 先解析折射源，主颜色等透明合成结束再解析。

共享路径省去一轮不透明绘制和一个独立的 Depth32Float 附件。1920 × 1080、1× 时可少申请约 7.91 MiB 深度存储，实际带宽和显存受硬件分块及驱动影响。主颜色和深度需要跨通道保留。使用缩小的折射源、多批玻璃、背面捕获、节点雾、辅助相机数据或设备附件额度不足时，自动独立捕获。现有应用无需修改。

[离屏回归](../../tests/three_shadows.rs)在相同画面中添加一块完全位于视口外的玻璃，使渲染器改用独立捕获。比较两条路径经过色调映射的中线 RGB，并检查背景清屏色、玻璃前后的遮挡和透射吸收。路径选择另有无 GPU 的单元测试。

```sh
cargo test --locked -p tide3d --lib transmission_shares_only
cargo test --locked -p tide3d --test three_shadows transmission -- --ignored --test-threads=1
```

## R45 离屏对照

[透明专项](../../tools/three/reference/transparent-faces.js)让两个双面外壳共享材质，其中一个做镜像，最靠近相机的绿条先加入场景。用黑色背景和青色自发光透射面隔离混合顺序的影响。三路执行同一模块，分辨率 640 × 400，4× MSAA，Apple M4，Chrome 159.0.8154.113 无头 WebGPU 与 QuickJS + Metal 离屏。下表按整图 RGB MAE（0–255）比较各端与原版 r188 WebGPU。每一轮中，Web 和 Metal 对原版的误差相同。

| 状态 | `5369cd5` | R45 |
| --- | ---: | ---: |
| 原四种状态，含双绘、单绘、单绘关闭深度写入和调整绿条顺序 | 0 | 0 |
| 透射面夹在外壳和绿条间 | 11.9792 | 0 |
| 透射面移至最前 | 13.5352 | 0 |
| 透射面用 `renderOrder` 提前绘制 | 0 | 0 |
| 父组提高顺序，覆盖子对象的提前绘制 | 13.5352 | 0 |
| 透射面倾斜穿过外壳 | 8.5872 | 0 |

[像素断言](../../tools/three/reference/transparent-faces.mjs)还检查状态间的变化。移过绿条时有 25,000 个像素变化。倾斜后有 21,000 个像素被外壳深度遮住，剩下 39,000 个像素可见。该实验验证对象顺序和深度覆盖，不能推断逐三角形排序、玻璃互折射或一般物理光照的精度。[Rust 离屏测试](../../tests/three_shadows.rs)另用九片玻璃和一层绿色透明面核对最远两片共用折射源时的混合顺序，以及切回分队列后的结果。

## 复跑

JS 检查数据包、包围球、分辨率范围和诊断。Rust 单元测试核对旧包兼容、重复记录和状态清理。GPU 测试在有 wgpu 设备的主机上读取离屏像素，检查近等深排序、镜像背面、双面顺序、八层边界、两种采样、缩放恢复、色散和预过滤背景。最后一条命令需先[构建 SDK 和原生宿主](../../tools/three/official/README.md#复跑)，结果位于 `target/transparent-faces/report.json`。

```sh
node --test packages/three/msaa.test.mjs packages/three/sprites.test.mjs packages/three/target-passes.test.mjs packages/three/retained-scene.test.mjs tools/three/reference/pbr-maps.test.mjs
cargo test --locked -p tide3d --lib trans
cargo test --locked -p tide3d --test three_shadows -- --ignored --test-threads=1
node tools/three/reference/transparent-faces.mjs
```

这些检查不覆盖交互窗口或手机硬件。R45 沿用 RFC v1 的分工，JS 提交相机、对象和独立着色器绘制指令，Rust 负责内置表面的排序、双绘调度与资源生命周期，GPU 执行合成。
