# Alpha-2 · ShaderPass 的持久绘制表

[架构基线](architecture-rfc-v1.zh-CN.md) · [Render World](render-world.zh-CN.md) · [研发计划](engine-plan.zh-CN.md)

OX Alpha 先后绘制多个目标。每一遍都可能更换材质、隐藏部分对象，或修改同一纹理引用。旧路径每遍重新发送所有绘制命令，并给每个对象复制一份相机和 GPU 对齐填充。原生宿主现在按目标持久保存命令，Rust 从紧凑数据恢复当前遍的 GPU 布局。游戏继续使用 `setRenderTarget()`、`render()` 和 `dispose()`。

## 持久数据和每遍数据

| 数据 | 处理方式 |
| --- | --- |
| 绘制顺序、程序、几何和实例缓冲区、绘制范围、实例数、纹理句柄 | [SDK](../packages/three/targets.js) 按绘制顺序比较当前目标的上次快照。仅发送变动行和新行，并上报当前行数以截断旧尾部。屏幕使用目标 0。调整渲染目标尺寸会释放旧目标并重建快照 |
| 清屏颜色、观察矩阵、投影矩阵、相机位置 | 每遍一份，共 40 个 Float32 |
| 世界矩阵、模型观察矩阵、法线矩阵 | 每次绘制 41 个 Float32，法线矩阵传 9 项。公开的 `modelViewMatrix` 和 `normalMatrix` 仍在 JS 更新 |
| 用户 uniform | 每遍读取 getter、颜色、向量和数组，按 vec4 槽上传。直接写 `uniforms.time.value` 不需要手动标脏 |
| 顶点属性 | 程序创建时保存布局。属性引用或版本变化时，普通的非归一化 Float32 列可借给 Rust 交织。缺失列和短列的尾部补零。归一化、其他数值类型及自定义读取器沿用 JS 转换 |

[原生绑定](../packages/native-js/src/targets.rs) 同步消费 TypedArray。每行编辑是 Uint32 数组，依次为行号、程序、顶点、索引、实例缓冲区、起点、数量、实例数、用户 uniform 浮点数、纹理数和纹理句柄。[Rust 解包器](../packages/native-js/src/targets_compact.rs) 检查顺序、长度和新行完整性，重建 256 字节对齐与零填充。解析成功后交换行表，提交异常或宿主拒绝时 SDK 丢弃快照，下次完整提交。离屏遍按原顺序编码，最后的屏幕遍另存当前数据。重复绘制同一个目标不会覆盖前一遍已经提交的材质值。

浏览器和旧宿主没有 `target_draw_compact` 时沿用完整指令。顶点交织独立检测 `target_attributes`。每遍紧凑接口最多接受 1,048,576 行、每行 8 个纹理，扩展的 uniform 缓冲最多 256 MiB。目标持有行表直到释放，宿主复用临时表与缓冲区的容量。大量临时渲染目标仍需调用 `dispose()`。

## 测量与回归

`renderer.info.tide` 是最近一次渲染的计数。一个游戏步有多遍时，分别读取后求和。

| 字段 | 含义 |
| --- | --- |
| `passDraws` / `passEdits` | 紧凑协议的总绘制行数与实际提交行数，旧路径均为零 |
| `passBytes` | 本遍实际提交的命令和 uniform 视图字节数，已计入 `transferBytes` |
| `passExpandedBytes` | 同一批绘制若按原有对齐布局传输所需的字节数，旧路径与 `passBytes` 一致 |

macOS QuickJS 设备测试跑 36 帧，每帧将一个平面绘制到半浮点目标，再在屏幕上采样。第 18 帧改变目标尺寸和材质颜色。72 次绘制共产生 4 行编辑，命令与 uniform 共 25,800 字节，原布局等价为 47,664 字节，减少 45.9%。两次读回中心像素分别为红和绿。这个小场景仅验证提交协议和渲染结果，不代表 OX Alpha 的性能。Rust 仍遍历绘制表并展开 GPU 数据，视图字节数不能换算为实际内存复制、GPU 上传或帧率。

在仓库根目录执行以下检查。最后两行需要桌面 GPU。

```sh
node --test tools/three/reference/targets.test.mjs
cargo test --locked -p tide3d-js --lib targets::compact
cargo build --locked -p tide3d-js --bin tide-js
TIDE_JS_BIN="$PWD/target/debug/tide-js" node --test tools/three/reference/targets-native.test.mjs
```
