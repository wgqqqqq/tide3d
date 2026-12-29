# Alpha-2 第二十九轮 · 常驻视图与 GPU 可见性

[研发计划](engine-plan.zh-CN.md) · [平面流](gpu-planar.zh-CN.md) · [GPU 分类](../src/driven/visibility.wgsl) · [固定数量绘制](../src/driven/masked.wgsl) · [相机缓冲](../src/driven/raster.rs)

## 变化与边界

- **视图常驻**　每个渲染器在 CPU 保留一份最终的主视图 uniform，按字节比较。完全一致时跳过队列写入。仅投影矩阵、眼位、分辨率、LOD 阈值或输出编码变化时，只更新前 96 B。首帧、雾、阴影投影或着色选项等其余字段变化时写入完整 1488 B。光源、阴影层相机、几何和实例另计。缓存绑定到持有该缓冲区的渲染器，交替相机按实际内容更新。沿用原有的每次记录后先提交再切换视图的要求。
- **平面流分类**　超过 512 个的平面实例批次，视锥和 LOD 分类从最终常驻矩阵取四个标量，重建直立姿态的其余项。这样即使本帧上传的是增量包，分类仍与绘制共享同一份最终位姿。使用原有保守包围盒、投影阈值和稳定压紧顺序。普通三维变换继续读完整矩阵。着色器只引用 4 个分量，实际显存流量还取决于步长、缓存行与编译结果。代价是多一个计算管线变体。
- **Masked**　对于可以执行计算着色器、无法使用间接绘制的 iOS 模拟器，计算着色器在写可见 ID 时一并填充各 LOD 的隐藏尾部。两者写入不同区间。小批次使用工作组内已同步的前缀总数，大批次使用前一轮扫描写入的计数。采用间接绘制的设备继续由 GPU 生成绘制数量，无需写隐藏尾部。Direct 不执行可见性分类。

无需修改 TypeScript。Rust 侧可查看 `FrameGraph.view_bytes`、`planar_classified` 与 `visibility_dispatches()`。命中可见性缓存时，后两者为 0。原生进程设置 `TIDE_VISIBILITY=legacy` 后启动可关闭四分量分类及 Masked 融合，保留视图去重。

## 回读验收

Apple M4，Metal，64 × 64 离屏，4× MSAA。使用同一 GPU 分别执行原实现与优化后的 Masked 管线，测试代码显式选择该路径。每批读回两个 LOD 的绘制计数、每个可见 ID 与全部隐藏标记，逐项核对顺序。额外的 ID 缓冲拷贝权限只在单元测试启用。

| 数量 | 高细节 | 低细节 | 优化前派发 | 优化后派发 |
| ---: | ---: | ---: | ---: | ---: |
| 512 | 256 | 128 | 2 | 1 |
| 513 | 257 | 128 | 4 | 3 |
| 10,000 | 5,000 | 2,500 | 4 | 3 |
| 100,000 | 50,000 | 25,000 | 4 | 3 |
| 100,000 全部移出视锥 | 0 | 0 | 4 | 3 |
| 100,003 | 50,002 | 25,001 | 4 | 3 |

表中为可见性派发次数，不包含位姿展开。常规间接绘制的派发数保持不变。另用实际间接命令读取 10 万实例的裁剪边界，最后一项从视锥外移到右侧剪裁面，再移出，计数依次为 25,000、25,001、25,000。切换为同数量、带高度位移的完整矩阵后计数为 0。每次重复相同视图时可见性派发归零。视图专项覆盖静态视图、交替相机、眼位、雾和投影阴影的启停与方向变化。

这些专项核对 GPU 输出与实际提交工作量。手机功耗、GPU 耗时及整帧呈现时间仍需单独测量。

## 复测

```sh
cargo test --locked --release -p tide3d --lib masked_lod_streams -- --ignored --nocapture
cargo test --locked --release -p tide3d --test planar_stream -- --ignored --skip bench_planar --test-threads=1 --nocapture
TIDE_VISIBILITY=legacy cargo test --locked --release -p tide3d --test planar_stream -- --ignored planar_visibility --nocapture
```
