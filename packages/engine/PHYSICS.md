# 射线查询与斜坡

Alpha-2 P0。平台游戏可以让角色沿坡面移动、跳起和落地。驾驶游戏可以从车轮向下探测路面，读取距离和法线。两种玩法使用同一套固定步物理，宿主无需分支。

## 从平地走上平台

以下代码放在关卡构建函数中。`ground`、`ramp`、`deck` 和 `runner` 是已加入关卡的 three.js 对象。假定父级没有变换，游戏启用默认重力。游戏自行创建可见网格。

```ts
ground.position.set(0, -0.5, 0);
ramp.position.set(0, 1, 0);
deck.position.set(4, 1, 0);
runner.position.set(-3, 0.5, 0);

level.body(ground, { type: 'static', size: [20, 1, 4] });
level.body(ramp, {
  type: 'static', collider: 'ramp', uphill: '+x', size: [4, 2, 4],
});
level.body(deck, { type: 'static', size: [4, 2, 4] });
const body = level.body(runner, { type: 'dynamic', size: [1, 1, 1] });
body.move(6, 0);
```

`level.body` 在关卡退出时自动移除碰撞体。也可以调用 `game.physics.attach(object, options)` 并自行管理 `body.destroy()`。

- 斜坡是静态实心三棱柱。原点在轴对齐包围盒中心，`size` 是世界坐标中的 XYZ 全长，必填，每个分量至少为 10⁻⁶。`uphill` 可取 `'+x'`、`'-x'`、`'+z'` 或 `'-z'`。示例中坡脚在 X = −2、Y = 0，坡顶在 X = 2、Y = 2。视觉物体的旋转不会改变坡向。
- 动态体保持轴对齐。箱底沿上坡方向的前缘首先接触斜面，所以中心距离坡脚半个箱宽时就会开始抬升。支撑产生的高度变化不会积累成起跳速度。`body.applyImpulse(0, 6, 0)` 可从坡面跳起。背面、侧面和底面有实体碰撞。
- 这是面向行走的支撑模型，暂不模拟转动、沿坡自由滑动、轮胎摩擦、任意旋转楔体或三角网格地形。传感器与触发区仍是轴对齐箱体，沿用每步首尾位置间的线段检测。

## 探测地面

在 `game.start()` 后读最近一次完成的模拟步。站在上述斜坡上时，用箱底上坡侧的 X 坐标查询实际支撑点。

```ts
const [x, y, z] = body.worldPosition;
const hit = game.physics.raycast([x + 0.5, y, z], [0, -1, 0], {
  maxDistance: 4,
  exclude: body,
});
const grounded = hit !== null && hit.distance <= 0.5001 && hit.normal.y > 0;
```

起点和方向接受三元组或 `THREE.Vector3`。方向必须非零，Rust 会归一化。距离按世界单位计，包含终点，默认最大值为 10¹²。默认仅查询实体，`includeSensors: true` 同时包含传感器和触发区。`exclude` 可跳过一个本游戏的有效刚体。

命中返回 `{ body, distance, point, normal }`。其中 `body` 保持原对象身份，`point` 和 `normal` 是独立的 `THREE.Vector3`。从实体内部出发时距离和法线均为零。等距时选句柄较小的对象。未命中或尚未发布初始步时返回 `null`。查询不会消费待提交的命令。瞬移和新挂接在下一次模拟提交后可见，已销毁的句柄立即排除。

## Rust 与协议

纯 Rust 可用 `RigidBody::ramp(size, Ramp::PosX)` 配合 `Physics::step` 或 `Character::step_on`。独立模拟入口提供 `Kind::RampPosX` 等四个方向，以及 `Simulation::raycast` 和 `raycast_filtered`。直接调用 `RigidBody::cast_ray` 时，起点相对于包围盒中心。

固定步协议 v1 追加操作码 10、11、12、13，分别对应 +X、−X、+Z、−Z。沿用九项创建行和状态行。旧指令、事件及包头保持不变。新能力需要更新宿主。QuickJS 和 Wasm 共享独立的 `raycast(Float32Array)` 查询包。

| 内容 | 布局 |
| --- | --- |
| 查询 | `[1, ox, oy, oz, dx, dy, dz, range, includeSensors, ...排除的槽位与代际对]` |
| 未命中 | `[1]` |
| 命中 | `[1, slot, generation, distance, px, py, pz, nx, ny, nz]` |

## 回归

在仓库根目录执行。Node 测试依赖本次源码构建的 Wasm 包，仅验证逻辑和桥接。窗口、画面和设备交互需另验。

```sh
cargo test --locked -p tide3d --lib -- gameplay:: simulation::
cargo test --locked -p tide3d-js --lib simulation::
node tools/three/build.mjs
node --test packages/engine/physics.test.mjs packages/engine/trigger.test.mjs
```
