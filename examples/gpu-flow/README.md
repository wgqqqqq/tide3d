# 交潮 · Crosscurrent

[一个 TS 入口](main.ts)用三个 `GpuFlow` 驱动一万条曳光。青色和橙色光带相向而行，背景的蓝色微光各自漂移。波形由初始位置决定，每个实例始终在 XZ 平面匀速直行，越界后从对侧进入。

按[宿主说明](../../tools/three/native/README.md)准备环境，在仓库根目录任选一个平台启动。

```sh
cargo tide play examples/gpu-flow/main.ts --platform web
cargo tide play examples/gpu-flow/main.ts --platform desktop
```

空格暂停或继续，R 让三组光点同时回到起点。暂停时重开会停在初始画面。也可点击或轻触底部按钮。

## 固定步回放

```sh
cargo tide simulate --entry examples/gpu-flow/main.ts --input examples/gpu-flow/replay.json \
  --host macos --ticks 180 --headless --json
```

查看 `final.components.flow`。三个时钟每秒前进 60 步。[回放](replay.json)在第 61 步暂停，第 91 步归零，第 121 步恢复，最终应为 `{"paused":false,"ticks":[60,60,60]}`。无窗口回放只核对逻辑。验证 GPU 运动和泛光请启动交互宿主。

## 绑定约束

每行种子是 `[x, z, vx, vz]`，速度单位为世界单位每秒。把几何体转平，保持绑定的单材质 `InstancedMesh` 世界矩阵为单位矩阵。固定步只调用 `flow.step()`，暂停时跳过，重开用 `flow.restart()`。实例位姿由 GPU 更新，脚本里的 `instanceMatrix` 不会跟随变化。渲染需要支持计算的 Tide3D 后端。碰撞、转向与避让请交给玩法模拟。详见[GPU 自主平面运动](../../docs/gpu-autonomous.zh-CN.md)。
