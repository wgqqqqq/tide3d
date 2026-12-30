# 物理、角色控制与空间查询

[固定步与交互](#在移动平台上记录落点) · [传感器与拾取](#传感器和一次性拾取) · [质量与碰撞分层](#推动箱子碰撞分层和斜放墙体) · [范围与查询层](#查找范围内的所有目标) · [旋转盒查询](#让查询匹配斜放的箱子) · [射线](#探测地面) · [球体扫掠](#让有宽度的物体穿过窄门)

## 让角色随平台移动，再跳离平台

在关卡构建回调中创建两个已经带有可见模型的 `THREE.Group`。下面的坐标假设关卡根节点没有变换。模型脚底应在 `pilot` 的局部 Y = −0.9。给平台和角色分别挂接物理，二者保持兄弟关系。

```ts
pilot.position.set(0, 0.9, 0);
platform.position.set(0, -0.25, 0);
level.add(pilot, platform);
const hero = level.character(pilot, { speed: 5, jumpHeight: 1.2 });
const lift = level.kinematic(platform, { size: [5, 0.5, 4] });

level.onInput('jump', () => hero.jump());
level.onTick(({ tick }) => {
  lift.moveTo(Math.sin(tick / 60) * 3, -0.25, 0);
  hero.walk(game.input.axis());
});
```

- `height` 是含两端的全高，默认 1.8。半径 `radius` 默认 0.34，全高至少为直径。两者都是世界单位，视觉缩放不改碰撞体。角色可以原地转身，胶囊始终直立。
- `walk([x,z], multiplier = 1)` 保留小于 1 的输入强度，长度超过 1 自动归一。速度单位为世界单位每秒，无输入时传 `[0,0]`。重力默认 −18。可按 `grounded` 和 `support === lift` 切换动画，两者反映最近完成的一步。角色悬空、同一步已申请跳跃或重力为零时 `jump()` 返回 false。
- `moveTo` 在下一个物理步移动并运送站在上面的角色。`teleport` 重置位姿和速度，适合重置平台。角色离开支撑后不再随平台运动。退出关卡会移除这两个句柄，手动管理生命周期可用 `game.physics.character` 和 `game.physics.kinematic`。
- 胶囊可以走四向坡道、绕墙角、跨过不高于身高 20% 的低台阶。高度、头顶空间与落脚点都影响通过结果。旋转平台、相互推挤、任意网格地形和载具动力学不在当前能力内。动态箱体仍走原有求解器。

完整游戏见[天穹突袭](../../examples/skybreak/main.ts)，后端对照与取舍见[评估记录](../../docs/rapier-evaluation.zh-CN.md)。

## 在移动平台上记录落点

接上例。玩家按 E 时，若已站上平台，记下角色中心相对平台的位置。即使落地和按键发生在同一步，也能读取刚刚确定的支撑体。

```ts
level.afterPhysics(() => {
  if (!game.input.pressed('interact') || hero.support !== lift) return;
  const [x, y, z] = hero.worldPosition;
  const [px, py, pz] = lift.worldPosition;
  game.save({ offset: [x - px, y - py, z - pz] });
});
```

`game.input.pressed(action)` 表示本固定步内动作至少一次从松开变为按下。`onTick` 和 `afterPhysics` 都能重复读取。即使同一步内已松开，`pressed` 仍为 `true`，此时 `held` 为 `false`。零步帧保留待处理输入，持续按住时后续补步不会重复触发。

1. 输入和 `onTick` 读取上一步位姿，提交本步移动。Rust 完成碰撞后，SDK 更新 `body.worldPosition`、速度、接地状态和 Three 对象，执行待处理的 `level.onReady`，再分发碰撞和传感器事件。
2. `game.models` 驱动的自动动画在事件之后采样。动画改变父节点时，SDK 将子刚体重新映射到原来的世界坐标。用物理控制角色根节点，把骨骼动画放在视觉子树。两个系统同时绑定同一个节点的位置会抛出 `TIDE_POSITION_OWNER`。
3. `game.afterPhysics` 和 `level.afterPhysics` 按订阅顺序同步执行，收到同一步的 `{ tick, delta }`。可在这里查询距离、调用 `game.actors.interact(player)` 或保存交互结果。存档仍由游戏显式选择数据。此时提交的移动或瞬移会在下一步生效。
4. 第三人称镜头跟随已修正的姿态，随后执行 [`afterStep`](SCHEDULER.md) 供读取最终机位。

每个固定步执行一次，`delta` 为 1/60 秒。初始化的 tick 0、零步帧和绘制都不会触发。固定步回调内可调用 `game.advance(0, events)` 将输入排到下一步或指定的未来 tick，返回 0，不推进时钟。回调内调用 `game.step()` 或传入正秒数的 `game.advance()` 会抛错。

`game.physics.get(node)` 获取当前句柄，未附加时返回 `undefined`。`size` 是已绑定的数量。`game.physics.tick` 表示最近完成的模拟步，启动前是 −1。`bridge` 返回计数副本。句柄销毁后立即失效，尚未提交的刚体会连同初始命令一起取消，不占用 Rust 代次。只有调度器可以提交命令和回写位姿。

三种固定步订阅都返回取消函数。取消立即生效，关卡订阅在退出或构建失败时自动取消。每步在消费输入后、执行 `onTick` 前确定本步订阅。在 `onTick`、物理事件或 `afterPhysics` 中新增的订阅从下一步开始，切关时也遵循此规则。需要跨关卡观察时使用 `game.afterPhysics`。

## 传感器和一次性拾取

`type: 'sensor'` 表示可反复进入的非阻挡箱体。`onEnter(actor)` 和 `onExit(actor)` 接收动态箱体或胶囊角色的 `Body`。同一对象停留期间不重复进入，单步穿过时先进入再离开。下面假设 `pad` 和 `coin` 是已加入关卡的网格。请在模块顶部导入 `addPickup`，在关卡构建回调里挂接物体。

```ts
import { addPickup, type Body } from '@tide3d/engine';

const inside = new Set<Body>();
level.body(pad, {
  type: 'sensor', size: [3, 1, 3],
  onEnter: actor => inside.add(actor),
  onExit: actor => inside.delete(actor),
});

let score = 0;
addPickup(level, coin, {
  size: [0.5, 0.5, 0.5],
  onCollect: () => { score++; },
});
```

`game.events` 记录 `sensorEnter` 和 `sensorExit`，其中 `a` 为运动对象 ID，`b` 为传感器 ID。销毁任一刚体会立即中止这对句柄的后续分发，不补发退出事件。手动销毁示例中的角色时也应将其从 `inside` 删除。

`addPickup` 接受 `level` 或 `game`，返回传感器的 `Body`。首次进入会先销毁刚体并隐藏网格，再调用 `onCollect(item, actor)`，因此同一步有多个角色进入也只会结算一次。奖励和存档由调用方负责。需要在收集前判断角色资格或检查背包容量时，直接用 `sensor`，确认收集成功后再销毁刚体。需要限制可触发对象所属的层时可传 `collisionMask`。

## 推动箱子、碰撞分层和斜放墙体

给动态箱体一个质量，按下按键时调用一次 `applyImpulse`。滑行、撞墙、反弹和减速由 Rust 按 60 Hz 模拟。这里的 `crate` 和 `wall` 是可见的 three.js 网格，墙体没有旋转过的父级。

```ts
const load = level.body(crate, {
  type: 'dynamic', size: [1, 1, 1],
  mass: 2, friction: 0.2, restitution: 0.6,
  collisionLayer: 3,
});
wall.rotation.y = Math.PI / 4;
level.body(wall, {
  type: 'static', size: [0.3, 2, 4],
  collisionYaw: wall.rotation.y, collisionMask: 1 << 3,
});
level.onInput('interact', () => load.applyImpulse(12, 0, 0));
```

- `mass` 仅用于动态箱体，单位千克，默认 1，可取 10⁻⁶ 至 10¹²。上例每次施加冲量，X 速度增加 6。`move(x, z)` 直接设置水平速度，`teleport` 清空速度，均保留质量和表面设置。
- `friction` 和 `restitution` 适用于动态、静态、可平移箱体，范围 0 到 1，默认 0。两箱接触时分别取两方系数的较大值。摩擦以正向冲量乘以摩擦系数为上限，沿切向减速到零。无重力且没有挤压力时，平放的箱体会继续滑行。相对法向速度小于每秒 0.5 时不反弹。胶囊角色继续使用原来的行走控制和支撑规则。
- `collisionLayer` 表示自身物理层编号 0 至 31，默认 0。`collisionMask` 是允许接触的层掩码，默认全开。只有双方都允许对方的层才会阻挡、支撑或触发传感器。设置 `collisionMask: 0` 可关闭这些交互。`queryLayer` 独立控制射线、球扫掠和范围查询，适合可以瞄准但不能挡路的物件。
- `collisionYaw` 适用于静态或仅平移的平台箱体，传绕世界 Y 轴的固定弧度，非零时必须显式提供旋转前的长宽高。底层按五个分离轴检测平移箱体与斜墙的连续接触，胶囊角色使用相同朝向的 Rapier 形状。空间查询默认跟随该朝向，另传 `queryYaw` 可单独覆盖。动态箱体本身保持轴对齐，尚无角速度、扭矩或旋转平台带动。
- 以上参数通过 `game.physics.attach` 或 `level.body` 创建时设置，SDK 更换配置需要重新挂接。关卡结束时，后者会自动移除刚体。`level.onReady(() => { ... })` 可在首次提交成功后读取查询结果。

[冲量试验台](../../examples/rigid-lab/README.md)用一份 TS 对照质量、摩擦、恢复系数、过滤和 45° 斜挡板。

## 箱体与坡面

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
- 这是面向行走的支撑模型，暂不模拟转动、沿坡自由滑动、轮胎摩擦、任意旋转楔体或三角网格地形。传感器仍是轴对齐箱体，检测本步首尾位置之间的扫掠。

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

起点和方向接受三元组或 `THREE.Vector3`。方向必须非零，Rust 会归一化。距离按世界单位计，包含终点，默认最大值为 10¹²。默认仅查询实体，`includeSensors: true` 也包含传感器。`exclude` 可跳过一个本游戏的有效刚体。

命中返回 `{ body, distance, point, normal }`。其中 `body` 保持原对象身份，`point` 和 `normal` 是独立的 `THREE.Vector3`。从实体内部出发时距离和法线均为零。等距时选句柄较小的对象。未命中或尚未发布初始步时返回 `null`。查询不会消费待提交的命令。瞬移和新挂接在下一次模拟提交后可见，已销毁的句柄立即排除。

## 让有宽度的物体穿过窄门

射线适合检测视线和瞄准。想让小车、投射物或跟随相机留出半径时，用 `game.physics.sweepSphere(origin, radius, direction, options)` 沿直线查询第一个接触。它只读取物理世界，碰到障碍后是否停下由游戏决定。

例如将一只边长为 1 的静态箱放在原点，等物理提交后，从右侧沿 −Z 测量。

```ts
import { Vector3 } from '@tide3d/three';

const origin = new Vector3(0.8, 0, 4);
const direction = new Vector3(0, 0, -1);
const options = { maxDistance: 5 };
const sight = game.physics.raycast(origin, direction, options);
const hit = game.physics.sweepSphere(origin, 0.5, direction, options);
const center = origin.clone().addScaledVector(direction, hit?.distance ?? 5);
```

只有这一只箱子时，`sight` 为空。球会先碰到竖直棱，球心前进约 3.1，停在 (0.8, 0, 0.9)。`hit.point` 是箱面接触点 (0.5, 0, 0.5)，`hit.normal` 约为 (0.6, 0, 0.8)。示例方向已归一化，若自己用其它方向计算球心，记得先归一化。

- 半径使用正的有限世界单位，须能以单精度表达，最大 10¹²。零宽查询用 `raycast`。`maxDistance` 指球心位移上限。过滤、返回类型、固定步时序与射线相同。查询自身所在位置时可传 `exclude: body`。
- 起点与物体重叠或刚好接触会返回距离 0、零法线和起始球心。此时不能用返回值计算推出方向。等距时按句柄选择。
- 盒体按平面和圆角精确判定，角色按直立胶囊判定。四向斜坡沿用 Rapier 凸棱柱，靠近接触边界时保留单精度求解容差。扫掠针对上一步的静止快照，不预测其它物体运动，也不推断可见网格形状。

## 查找范围内的所有目标

范围治疗、近距离拾取都可以直接使用 `game.physics.overlapSphere(center, radius, options?)`。它返回与球相交或相切的全部 `Body`，每个刚体只出现一次。中心接受 XYZ 三元组或 `THREE.Vector3`，按世界坐标解释。半径是正的有限世界长度，上限 10¹²，转成单精度后仍须大于 0。

把下面的代码放在关卡构建回调中。假设 `pilot` 和 `ally` 是已经加入关卡的两个角色模型。使用 `game.physics.character` 和 `game.physics.attach` 也能指定同样的查询层。

```ts
const team = 2;
const me = level.character(pilot, { queryLayer: team });
const friend = level.character(ally, { queryLayer: team });

level.onInput('interact', () => {
  const nearby = game.physics.overlapSphere(me.worldPosition, 4, {
    mask: 1 << team,
    exclude: me,
  });
  game.hud.set('inRange', Number(nearby.includes(friend)));
});
```

- 结果沿用创建时的 `Body` 身份，按内部句柄排序。访问网格用 `body.object`。首次模拟提交前或未命中时返回空数组。读取最近完成的模拟步，不触发拾取、伤害或碰撞事件。新挂接和瞬移在下次提交后可见，`destroy()` 立即排除旧对象。查询本身不做遮挡判断。
- `queryLayer` 是 0 至 31 的单个整数，默认 0。三种查询都接受 `mask`、`exclude`、`includeSensors`。默认查询全部层，忽略传感器。传 `mask: (1 << 2) | (1 << 5)` 只查第 2、5 层，`mask: 0` 没有命中。第 31 层支持 JS 位运算的有符号结果。即使启用 `includeSensors: true` 仍会应用掩码和单个有效刚体的排除条件。
- 范围判定使用盒体最近点、直立胶囊的轴线和半径、四向斜坡的实心三棱柱。贴近边界时受单精度舍入影响。查询遍历已提交的物理对象，按命中数量返回数据，尚未提供空间索引加速。
- 查询层和相机的 `object.layers` 彼此独立。查询层不改变物理解算、传感器事件或渲染可见性。

### 让查询匹配斜放的箱子

下面的 `panel` 没有旋转或缩放的父级。`queryYaw` 按世界 Y 轴弧度定义一个固定的盒体朝向。非零角度需要显式给出旋转前的三轴全长，以免重复旋转世界包围盒。

```ts
panel.rotation.y = -Math.PI / 4;
level.body(panel, {
  type: 'static', size: [3.3, 1.6, 0.65], queryLayer: 1,
  queryYaw: panel.rotation.y,
});
```

`overlapSphere`、`raycast`、`sweepSphere` 使用该角度，射线和扫掠仍然返回世界空间的接触点与法线。只传 `queryYaw` 时实体碰撞和传感器仍按轴对齐盒体求解。需要斜墙阻挡时使用 `collisionYaw`。视觉旋转不会自动改写查询角度。当前 TS 入口修改角度或层时需要销毁并重新挂接。暂不支持俯仰、翻滚或任意网格查询。

[回声阵列](../../examples/overlap-lab/main.ts)里按空格切换半径，C 切换全部、太阳能板和月光塔，E 开关传感器。底部三个按钮执行相同操作。远处的斜板包围盒距中心约 3.05 米，真实盒面约 3.23 米，因此 3.15 米的查询会跳过它。点亮所有层、打开传感器并扩大到 5.25 米，命中数应为 7。

## Rust 与协议

纯 Rust 可用 `RigidBody::ramp(size, Ramp::PosX)` 配合 `Physics::step` 或 `Character::step_on`。独立模拟入口提供 `Kind::RampPosX` 等四个方向，以及 `Simulation::raycast` 和 `raycast_filtered`。直接调用 `RigidBody::cast_ray` 时，起点相对于包围盒中心。

默认 `character` 特性提供 `Simulation::sweep_sphere(origin, radius, direction, max_distance)`。用 `sweep_sphere_filtered` 可另传传感器开关和排除句柄切片。返回值沿用 `RayHit`。关闭该特性的最小构建仍可使用射线与范围查询。

`Simulation::overlap_sphere(center, radius)` 返回 `Result<Vec<Handle>, Error>`。在 `Command::Attach` 后提交 `Command::QueryShape { handle, layer: 2, yaw: 0.0 }` 可设置查询层和盒体朝向。通过 `QueryFilter` 为 `overlap_sphere_filtered`、`raycast_with`、`sweep_sphere_with` 指定相同的过滤条件。

```rust
use tide3d::simulation::QueryFilter;

let filter = QueryFilter { mask: 1 << 2, exclude: &[player], ..Default::default() };
let nearby = simulation.overlap_sphere_filtered(center, 4.0, filter)?;
```

QuickJS 和 Wasm 统一使用[固定步物理协议 v2](../../docs/simulation-protocol.md)。`submit` 批次头为 `[2, tick]`，返回快照头 `[2, tick, bodyCount, eventCount]`。`characterStates()` 只读，返回头 `[2, tick, count]`。创建传感器用操作码 9，对应事件 3 和 4。斜坡方向 +X、−X、+Z、−Z 分别用 10 至 13。查询层和朝向用 17，接触过滤和箱体表面分别用 18 和 19。

三种[只读查询](../../docs/simulation-protocol.md#只读空间查询)的输入、输出首项都为 2。掩码必须用低、高各 16 位表示，查全部层也要传 `65535, 65535`。球形扫掠的半径在掩码之前，所有排除句柄对在掩码之后。v1 物理批次和查询均会被拒绝。更换 SDK 后请同时更新 Wasm 和原生宿主。

## 回归

在仓库根目录执行。Node 测试依赖本次源码构建的 Wasm 包，仅验证逻辑和桥接。窗口、画面和设备交互需另验。

```sh
cargo test --locked -p tide3d --lib -- gameplay:: simulation::
cargo test --locked -p tide3d-js --lib simulation::
node tools/three/build.mjs
node --test packages/engine/test.mjs packages/engine/level-scope.test.mjs packages/engine/physics.test.mjs packages/engine/trigger.test.mjs packages/engine/third-person.test.mjs
```

准备好 [Web 和原生宿主](../../docs/gameplay-foundations.zh-CN.md)后可执行专项，自动输入与画面采集另用最后一行命令。

```sh
cargo tide play examples/overlap-lab/main.ts --platform web
cargo tide play examples/overlap-lab/main.ts --platform desktop
node tools/three/reference/overlap-lab.mjs all
```
