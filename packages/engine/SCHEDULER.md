# 固定步与镜头顺序

一个 `Game` 共享一条 60 Hz 时间线。物理、关卡、模型都可按需安装。只需要按固定步更新 three 对象时，可以直接使用最小入口。

```ts
import { Game } from '@tide3d/engine';
import { Scene, PerspectiveCamera, Group } from '@tide3d/three';

const scene = new Scene();
const camera = new PerspectiveCamera();
const rotor = new Group();
scene.add(rotor);

const game = new Game({ scene, camera });
game.onTick(({ delta }) => {
  rotor.rotation.y += delta;
});
game.start();
```

## 选择回调

| 时机 | 接口或执行者 | 可以读取的状态 |
| --- | --- | --- |
| 1. 输入边沿 | `input.on`、`input.onRelease` | 恢复上一步权威位姿，本步输入按顺序消费 |
| 2. 移动与逻辑 | `onTick` | 上一步位姿与当前输入。提交移动、施力或动作意图 |
| 3. 模拟提交 | 引擎、`level.onReady`、物理事件 | 本步位姿已发布。先执行一次性就绪回调，再分发碰撞和传感器事件 |
| 4. 自动动画 | `game.models` | 采样本步骨骼。若父级变化，恢复子刚体的世界位置 |
| 5. 姿态修正与结算 | `afterPhysics` | 本步物理与动画结果，可做交互、IK 和存档 |
| 6. 跟随机位 | `addThirdPerson` | 使用已修正的位置、锁定目标和遮挡查询 |
| 7. 最终观察 | `afterStep` | 可以读取、记录或覆盖本步镜头 |

`onTick`、`afterPhysics`、`afterStep` 可注册在 `game`、`level` 或组件的 `scope` 上，回调拿到同一份只读 `{ tick, delta }`，返回的取消函数立即生效。最终观察可以早于控制器创建注册。同一阶段内部按注册顺序执行。每个固定步在消费输入后确定本步订阅，之后新增的订阅从下一步开始。在本步卸载再重挂同名组件也遵循这条规则。

`afterStep` 跟随模拟步数。绘制前可能没有固定步，也可能执行多个固定步。初始化、零步帧、截图与重复绘制均不会额外触发它。原生 Rust 的 `GameLoop::update` 按宿主帧调用，频率与这里的每步回调不同。

## 时间与失败

- 第一次 `start()` 提交 tick 0，执行已注册的就绪回调。没有物理系统也会完成逻辑提交。tick 0 不积分、不消费输入、不触发常规固定步订阅。
- 手动回放用 `step(events)` 精确推进一步，或用 `advance(seconds, events)` 返回本次推进步数。宿主秒数先转换为 f32，再以双精度累计。每次最多补六步，临界值误差保留到下一帧，和 Rust `FixedClock` 的有限非负时间规则一致。
- `input.set(action, pressed)` 和 `input.drag(dx, dy)` 给下一步排入按键和归一化拖动量。拖动单位是视口宽、高的比例。脚本输入批次验证失败时整批拒绝。回调内可调用 `advance(0, events)` 排入未来输入，禁止重入步进。
- `stop()` 丢弃时间余量和本帧尚未执行的补步，保留当前步号。再次启动或手动步进不会重复初始化。永久退出用 `dispose()`，解除订阅和排队输入。
- 固定步与输入回调须同步完成。输入、逻辑或模拟提交阶段抛错时，任意脚本副作用无法回滚。时钟停留在最后成功提交的步号，下一次推进抛出 `TIDE_STEP_FAILED`。销毁该实例，修复故障，再创建游戏。若就绪、碰撞事件、动画或观察回调在提交后抛错，保留已提交步号，中断剩余阶段，可从下一步继续，不会重放本步。

[通行与镜头](../../examples/clearance-lab/main.ts) 在 `onTick` 提交门的位置，`afterStep` 再读机位。[角色分层与挂点](../../examples/motion-lab/main.ts) 在 `afterPhysics` 观察动画骨骼。
