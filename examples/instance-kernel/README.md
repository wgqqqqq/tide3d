# 星涡 · 32,768 颗星的三维旋臂

[入口](main.ts)只用三个基础对象组织计算和绘制。一个 `InstancedMesh` 对应一批星点，`GpuKernel` 定义单颗星每步如何运动，`WebGLRenderer` 负责提交场景。四批星点共用同一段 WGSL，颜色、半径和分散程度由 TS 指定。

按[宿主说明](../../tools/three/native/README.md)准备环境后，从仓库根目录启动。

```sh
cargo tide play examples/instance-kernel/main.ts --platform desktop
cargo tide play examples/instance-kernel/main.ts --platform web
```

每行 `state` 有四个浮点数。前三项是世界坐标，第四项是绕轴运动的相位。第一帧先走一步生成初始星图。此后 GPU 按每秒 60 步更新相位，根据星点序号 `i` 和半径计算三维位置。试着改动 `height` 的正弦波，或把 `0.055` 改成负值让旋臂反转。

每颗星独立更新，不读取邻居。帧间隔上限为 100 ms，长时间挂起后跳过超出的时间。保持每个网格的世界矩阵为单位矩阵，使用单个不透明材质。实例位置保留在 GPU，JS 的 `instanceMatrix` 不会逐帧回写。运行需要支持计算着色器的宿主。
