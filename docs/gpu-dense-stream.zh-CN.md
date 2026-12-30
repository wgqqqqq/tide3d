# 动态实例上传与 GPU 可见性

[研发计划](engine-plan.zh-CN.md) · [《掌上城市》接入](../examples/pocket-city/regions.ts) · [Metal 回归用例](../tests/dense_stream.rs)

## 让 Rust 直接提交模拟结果

已有区域路网、单区的车辆初始状态和区域布局时，游戏只需绑定一个容量足够的 `InstancedMesh`。

```ts
import * as THREE from '@tide3d/three'
import { NetworkFlow } from '@tide3d/engine/kits'

const flow = new NetworkFlow(road, { agents, regions })
const cars = new THREE.InstancedMesh(geometry, material, agents.length * regions.length)
flow.bind(cars)
scene.add(cars)

function fixedUpdate() {
  flow.advance(1)
}

function focusCenter() {
  flow.observe({ minX: -110, minZ: -110, maxX: 110, maxZ: 110 })
}
```

`observe` 只改变当前提交窗口。持续聚焦时把同一窗口作为 `flow.advance(1, -1, windowBounds)` 的第三个参数。窗口外的区域仍在模拟。绑定期间由 Rust 写入姿态，保留 JS 侧的统计摘要。显式读取 `flow.agents` 会产生快照。绑定暂不支持实例颜色、形变纹理和自定义 Shader。需要自行写矩阵可先 `flow.unbind()` 再 `flow.sync(cars)`，卸载时调用 `flow.dispose()`。

## Rust 宿主如何选择上传方式

一次 `renderer.upload(&device, &queue, id, &mesh)?` 后，可以在同一批次交替使用两种更新。相机移动且实例集合不变时，可以跳过两者。

| 输入变化 | 调用 | 代价 |
| --- | --- | --- |
| 大部分实例变动 | `renderer.sync_dense(&device, &queue, id, &mut records)?` | 校验矩阵，非空时整批写入一次，交换两个 Vec 的所有权，下一帧重建可见表 |
| 少量位置、颜色或材质槽变动 | `renderer.sync(&device, &queue, id, &records)?` | 对照驻留快照，至多合并为八段写入，纯颜色编辑可复用可见表 |

`sync_dense` 成功后，`records` 持有**上一次提交的数据**，重新填充前要 `clear()`。传入空向量可隐藏批次。非法矩阵在写入前被拒绝，两个缓冲区均不交换。可用 `resident_instances(id)` 借读最新 CPU 快照。

密集路径省去逐行差异规划和 CPU 快照深拷贝。每个实例仍需 64 字节矩阵和 4 字节颜色与材质槽。提交 10 万条时，单次队列写入 6.8 MB，两份等长 CPU 记录合计 13.6 MB，另有 GPU 缓冲区与暂存开销。先缩小模拟提交窗口能减少上传量。GPU 视锥剔除发生在上传后，节省的主要是后续绘制工作。

## 复核路径与结果

普通 Rust 宿主用 `app.set_render_mode(RenderMode::Direct)`、`Auto` 或 `GpuDriven` 选择路径。原生 three 兼容宿主可在创建渲染器前设置环境变量 `TIDE_RENDER_MODE=direct`、`auto` 或 `gpu`。未设置时保留原策略。设备能力、缓冲区限制和负载都可能影响实际路径。

读本帧的 `renderer.frame_graph().path` 和 `visibility_dispatches()` 要放在绘制编码之后。要核对实例数，可在同一 encoder 提交前调用 `renderer.copy_draw_counts(&mut encoder, &dst)`，仅当返回 true 时读取。目标缓冲区需有 `COPY_DST` 和足够容量，按活跃批次上传顺序每组两个 `u32`，分别表示高、低细节的实例数。测试加 `MAP_READ`，提交后再映射。性能回放不做逐帧回读。

```sh
cargo test --locked -p tide3d --lib driven::
cargo test --release --locked -p tide3d --test dense_stream -- --ignored --test-threads=1 --nocapture
```

Apple M4、macOS Metal、单批次、64 × 64 RGBA8、固定相机、同色三角形。下表为实际间接绘制参数的回读值，每轮再将最后一个实例移进视锥，仅改颜色，最后对比 Direct 和 GPU 图像。

| 提交数 | 首次可见 | 单行移动后可见 | 初次与移动后各自的派发数 |
| ---: | ---: | ---: | ---: |
| 10,000 | 2,500 | 2,501 | 3 |
| 100,000 | 25,000 | 25,001 | 3 |
| 100,000 | 0 | 1 | 3 |
| 10,000 | 5,000 | 5,001 | 3 |
| 100 | 50 | 51 | 1 |
| 10,000 | 100 | 101 | 3 |

以上 Direct 与 GPU 的初次、改色后图像逐字节一致。缓存命中和单行改色均为 0 次可见性派发。100 条时强制 GPU，采用一次融合压缩。清空后再提交 2 条，读回 1 条可见。

另测全量移动时两种上传 API 的 CPU 时间，release 构建，交替次序，每种预热 8 次后取 64 样本。计时包含校验和 `queue.write_buffer`，排除输入生成、队列提交与等待，未绘制图像。

| 条数 | sync P50 / P95（µs） | sync_dense P50 / P95（µs） |
| ---: | ---: | ---: |
| 10,000 | 127.62 / 301.75 | 99.88 / 197.75 |
| 100,000 | 1,405.71 / 2,007.12 | 883.62 / 1,244.21 |

该微基准只比较同一 Rust 渲染器的上传准备成本。具体游戏选择 Direct 或 GPU 应以同机相同视角、画质和负载的整帧结果为准。
