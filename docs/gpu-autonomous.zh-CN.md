# Alpha-2 第三十一轮 · GPU 自主平面运动

适用于互不影响的平面粒子、背景车辆等表现对象。初始位置、速度和朝向在同步时写入一次，GPU 从本地实例矩阵继续推进。Rust 只在显式请求 CPU 快照时才批量重算。需要路权、避让、碰撞、动态转向或精确游戏状态时继续使用 Rust 模拟，可搭配[无损预测流](gpu-motion.zh-CN.md)。

## TypeScript 入口

在已有 Tide3D 场景中，用 `GpuFlow` 接管一个 `InstancedMesh`。绑定期间保持网格世界矩阵为单位矩阵，使用单材质，实例数量、变换、颜色和剔除交给流管理。

```ts
import * as THREE from '@tide3d/three';
import { GpuFlow } from '@tide3d/engine';

const particles = new Float32Array([0, 12, 3, 0, 10, -8, -2, 1]);
const mesh = new THREE.InstancedMesh(
  new THREE.BoxGeometry(1, 1, 2),
  new THREE.MeshBasicMaterial({ color: 0x61e1fc }),
  particles.length / 4,
);
const flow = new GpuFlow({ bounds: [-32, -24, 32, 24], particles }).bind(mesh);
scene.add(mesh);

// 每个固定步调用一次
flow.step();
// 每个渲染帧提交一次
renderer.render(scene, camera);
```

暂停时跳过 `step()`，恢复时继续推进。可用 `seek(tick)` 定位，`restart()` 重开，`dispose()` 解除绑定并释放脚本侧种子。每个渲染器首次提交或材质槽改变时发送种子，日常只传变化后的时刻。GPU 负责实例变换，脚本中的 `mesh.instanceMatrix` 不会逐帧写回。

可直接运行[《交潮》](../examples/gpu-flow/README.md)，同一份 TS 创建三批共一万条曳光，支持暂停、继续和重开。另有[双端采样记录](parallel/autonomous.json)。

## Rust 接口

以下示例使用已上传几何体的 `BatchRenderer`。以世界单位和每秒速度描述平面运动。宿主决定每帧经过多少个固定步。

```rust
let bounds = [-32., -24., 32., 24.];
let seeds = [[0., 12., 3., 0.], [10., -8., -2., 1.]];
renderer.sync_planar_flow(device, queue, id, &seeds, bounds, slot)?;
renderer.advance_planar_flow(queue, id, 1)?;
```

- 每步 1/60 秒。步数为零或只重绘时暂停。同步后可在首帧绘制前直接推进，多次调用合并为一次计算派发。各帧按顺序编码与提交。
- `seek_planar_flow(queue, id, tick)` 跳至任意 `u32` 时刻。向前定位时计算相对上次目标的增量。倒退、重新绑定和 `restart_planar_flow(queue, id)` 从不可变种子重建。超过时钟上限的推进会被拒绝。
- 每行是 `[x, z, vx, vz]`，朝向取原始速度归一化后的方向，零速度默认朝 −Z。边界是 `[min_x, min_z, max_x, max_z]`，两轴分别在左闭右开区间回绕。越界初始位置也按此规则归入区域。
- 坐标和边界范围为 ±16,384，量化单位为 1/1,024。每步位移取 `round(v × 1024 / 60)`，半单位向远离零方向取整。速度过小可能量化到静止。坐标、速度均须有限，量化后两轴跨度必须为正。
- 单批至少 1 个实例。先用 `supports_planar(device, count)` 检查计算能力与设备上限。Rust 入口遇到不支持的设备显式报错。宿主可选择 CPU 模拟和普通矩阵流。重新提交普通矩阵、其他平面流或删除批次会结束该批的自主运动。

## 成本与一致性

| 操作 | 实例写入 | 额外配置写入 | CPU 处理 |
| --- | ---: | ---: | --- |
| 初次同步 | 24N B | 32 B | 量化与检查 N 行 |
| 连续相同步数或连续单步绝对定位 | 0 B | 稳态 0 B | 每批更新时钟 |
| 步数或重置标志改变 | 0 B | 每次改变 8 B | 每批更新时钟 |
| 暂停重绘 | 0 B | 0 B | 无额外推进派发 |
| 显式 `resident_instances(id)` | 0 B | 0 B | 首次按当前时刻生成 N 行快照，复用至下一次变动 |

`SyncStats.bytes` 仅计算实例数据。配置、相机和其他渲染阶段分别统计。GPU 保留每实例 24 B 种子和既有 68 B 实例记录。CPU 保留 24 B 种子以便按需检查，每个批次还会同步首条变换，用于透明排序与单实例分组剔除。正常推进无需 CPU 生成或扫描整批姿态，也不回读 GPU。GPU 每个运动步骤更新 X/Z，派发位于剔除、阴影与颜色绘制之前。可见性缓存随推进失效。暂停且相机不变时可复用之前的可见结果。

量化后的坐标可由 32 位浮点数精确表示。GPU 以整数做回绕计算。单次提交累计不超过 120 步时直接求模，大跨度定位使用六段 64 进制乘法取模，避免 32 位溢出。Rust 快照用 64 位整数独立计算目标位置。该能力限定在声明的定点精度和独立匀速模型下，不能代替完整交通模拟的性能数据。

## Metal 验证

```sh
cargo test --release --locked -p tide3d --lib driven::planar::autonomous -- --ignored --test-threads=1
cargo test --release --locked -p tide3d --test planar_stream autonomous -- --ignored --test-threads=1
```

Apple M4 · macOS Metal · Rust 1.98.1 release

- 10,000 与 100,000 实例，初次分别写入 240,000 B 和 2,400,000 B。之后推进、绝对定位、重开和暂停的姿态写入与扫描条数均为 0。64 × 64 离屏 Direct 与 GPU Driven 逐像素匹配独立 CPU 矩阵参考。验证正反向过界时画面确实变化，间接绘制数量与冻结时的派发数正确。
- 100,003 条实例在三组边界下实际回读，包含坐标极值、非二次幂跨度和仅一个定点单位的范围。连续前向定位、120/121 步、最大时钟、回退与重开后的 68 B 记录均与按需 CPU 快照逐字节相同。仅测试缓冲区启用读回。
