# 透明排序与屏幕空间折射

Alpha-2 R43，参照 three.js r188。适用于 `@tide3d/three` 的内置材质、WebGPU 与原生 wgpu。透明物体按对象排序，多层折射标记为 `approximate`。材质、贴图通道和色散参数见 [PBR](PBR.md)。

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

## 排序与适用范围

- 各相机依次绘制不透明物、透射物和普通透明物。透射与透明队列各自按最近一层 Group 的 `renderOrder`、对象的 `renderOrder`、投影深度降序和对象 ID 升序排列。手动改变绘制顺序时，深度测试和深度写入仍然生效。
- JS 用原始包围球中心计算齐次裁剪坐标的 Z，精灵取世界位置。展开线段、点和改变 drawRange 不改变排序中心。涉及多批时，每批另传 6 个 f32，包含深度和三项排序值的舍入余量。Rust 用 f64 相加后排序。该做法能区分许多落入同一个 f32 的值，不能无损保留所有 JS 数值。旧视图的零余量行仍可解码。
- `InstancedMesh` 使用整个对象的包围球。移动实例后按 three.js 的约定调用 `computeBoundingSphere()` 更新边界。GPU 独占的实例流若没有显式包围球，使用对象原点。批内实例保持原有顺序。自定义着色器另行提交，未参与全局混排。

## 画质与开销

- 捕获当前相机的不透明内置材质，逐层从远到近加入玻璃。最多八层，超出时保留最近七批的独立输入，其余共用最远层的背景。`transmissionBatches` 和 `transmissionLayers` 是 GPU 剔除前的提交批数和计划层数。每个材质首次启用时，`renderer.info.warnings` 记录 `TRANSMISSION_SCREEN_SPACE`。
- 每层需要一份带多级纹理的 HDR 输入。双面物体另捕获背面，开启透明混合时按背面、正面绘制，`forceSinglePass` 可关闭主画面的两次绘制。普通透明物、HUD 与自定义着色器不进入折射源。交叉网格、批内遮挡和屏外内容仍是近似，屏外出射点使用环境探针。
- `transmissionResolutionScale` 默认 1，范围 (0, 1]。宽高分别乘以系数，向下取整且最小为 1。半分辨率的像素数约为原来的四分之一，细线与色散边缘可能变淡。修改尺寸、采样数或清空玻璃后，旧附件释放。
- 单面单批需要一张 RGBA16F 多级纹理，其余情况交替复用两张。1× 通过复制上层第零级保留颜色。4× 保留多采样 HDR 和深度，直接解析到下一张纹理。每次新增输入都要再生成多级纹理。以 768 × 512、4×、全分辨率和两张多级纹理估算，仅折射附件约 26 MiB，含 12 MiB 多采样颜色、6 MiB 深度、约 8 MiB 解析纹理，不含主画面、探针或驱动对齐。该估算不代表实测显存或帧率。
- 共享背景与环境的 PMREM 纹理直接按 `backgroundBlurriness` 选 GGX 层级，背景强度和旋转独立于照明。普通全景图和立方图启用模糊时使用角度高斯过滤。Basic 或 Phong 的独立反射需要清晰的源立方图，不能同时把该图用作模糊背景。未模糊的共享 HDR 全景为折射保留至多 1024 × 512 的线性图像，首次启用玻璃可能重建探针。其他全景背景可使用显示代理。

## 复跑

JS 检查数据包、包围球、分辨率范围和诊断。Rust 单元测试核对旧包兼容、重复记录和状态清理。最后一条在有 wgpu 设备的主机上读取离屏像素，检查近等深排序、镜像背面、八层边界、两种采样、缩放恢复、色散和预过滤背景。

```sh
node --test packages/three/msaa.test.mjs packages/three/sprites.test.mjs tools/three/reference/pbr-maps.test.mjs
cargo test --locked -p tide3d --lib trans
cargo test --locked -p tide3d --test three_shadows -- --ignored --test-threads=1
```

这些检查不覆盖交互窗口或手机硬件。R43 沿用 RFC v1 的分工，JS 提交相机和对象数据，Rust 负责排序与资源生命周期，GPU 执行合成。
