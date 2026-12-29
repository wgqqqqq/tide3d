# 在 GPU 上持续计算

`GpuKernel` 让一份状态在 GPU 上连续使用。`@tide3d/three` 负责提交计算和绘制，`@tide3d/engine` 提供描述计算的 API。原生与 WebGPU 可用相同的 TS。Rust 也可直接使用 [InstanceKernel](../../src/instance_kernel.rs)。

## 将计算结果交给 InstancedMesh

假设已有 `scene`、`camera`、`renderer`。每行四个数，前三个为世界坐标，第四个由应用定义。下面两个物体以不同速度上升。

```ts
import * as THREE from '@tide3d/three';
import { GpuKernel } from '@tide3d/engine';

const mesh = new THREE.InstancedMesh(
  new THREE.BoxGeometry(0.25, 0.25, 0.25),
  new THREE.MeshBasicMaterial({ color: 0x7adfff }),
  2,
);
scene.add(mesh);
const lift = new GpuKernel({
  state: new Float32Array([-1, 0, 0, 0.5,   1, 0, 0, 1]),
  update: 'p.y += p.w * dt;',
}).bind(mesh);

function fixedUpdate() { lift.step(); }
function draw() { renderer.renderRetained(scene, camera); }
```

每个 1/60 秒的固定步调用一次 `fixedUpdate`，绘制回调调用 `draw`。`update` 是 WGSL 语句，可用 `p: vec4f`、`i: u32`、`dt` 和 `controls: array<f32>`。同一对象的多个待处理步合并到一次 dispatch。两次绘制之间最多积累 120 步。`step(0, visibleCount)` 只调整可见前缀，取值从 1 到容量。网格的世界变换须为单位矩阵，使用单个不透明材质。JS 的 `instanceMatrix` 保留原值，拾取和碰撞不能依赖这里的 CPU 坐标。

完整的[星群示例](../../examples/instance-kernel/main.ts)包含固定步时钟和多个独立计算任务。沿路网行驶、跟车和让行可以直接使用[可选路网组件](GPU-NETWORK.md)。

## 单独运行，不需要场景

```ts
import * as THREE from '@tide3d/three';
import { GpuKernel } from '@tide3d/engine';

async function count() {
  const renderer = new THREE.WebGLRenderer();
  await renderer.ready;
  const kernel = new GpuKernel({
    groups: 1,
    state: new Uint32Array([40]),
    shader: `
      @group(0) @binding(0) var<storage, read_write> state: array<u32>;
      @group(0) @binding(4) var<storage, read_write> report: array<u32>;
      @group(0) @binding(5) var<uniform> config: vec4u;
      @compute @workgroup_size(1) fn main() {
        state[0] += config.x;
        report[0] = state[0];
      }
    `,
  });
  try {
    renderer.compute(kernel, 2);
    return (await kernel.readAsync())[0]; // 42
  } finally {
    kernel.dispose();
    renderer.dispose();
  }
}
```

`renderer.compute(kernel, steps = 1)` 立即提交一次计算。第二个参数是传给着色器的步数（0–120），工作组数由构造时的 `groups` 决定。多步、同步和边界检查由完整着色器实现。绑定网格的计算走 `step` 和绘制路径。当前支持 WGSL，不能直接传 three.js TSL 节点或使用它的 `dispatchSize` 签名。

## 完整 WGSL 的约定

只有一维 `main`，`groups` 为 1–65,535。声明所需的组 0 绑定即可，必须有实际写入。每个内核拥有自己的缓冲区，暂不支持在不同内核间传同一个存储句柄。

| binding | 用途 | 权限 |
| --- | --- | --- |
| 0 | `state`，首次上传，以后留在 GPU | storage 读写 |
| 1 | `data`，静态数据 | storage 只读 |
| 2 | `controls`，可在两次提交间等长替换 | storage 只读 |
| 3 | 绑定网格时由渲染器提供的实例输出，独立计算省略 | storage 读写 |
| 4 | `reportWords` 个 32 位字，默认 1 个 | storage 读写 |
| 5 | `vec4u(steps, materialSlot, visibleCount, 0)`，独立计算后 3 项为 0 | uniform |

- `state`、`data`、`controls` 接受非空 `Uint32Array` 或 `Float32Array`，保留原始位模式。可选输入省略时各占一个零字。`kernel.controls(packet)` 在下一次提交更新。先提交待处理的步数，再更换参数。
- 绑定网格时每条输出 17 个 `u32`。前 16 字是列主序世界矩阵的 `f32` 位模式，最后一字的高八位是材质槽，低 24 位是颜色。必须输出所有可见行。默认 `update` 自动写平移和白色。完整实现见 [lanes.js](kernels/lanes.js)。
- `readAsync()` 取最近一次有效提交的报告，返回 `Uint32Array`。WebGPU 在调用时排队复制，原生当前会同步等待。原生还可用 `read()`。避免每帧等待读回。`tick` 表示已请求的步数，不能作为 GPU 完成信号。
- 不能跨渲染器复用同一个任务。结束时调用 `kernel.dispose()`，网格、材质和几何体按各自生命周期处理。独立计算至少需要 4 个存储绑定，实例计算需要 5 个。设备限制、布局或 WGSL 不兼容会报错。
