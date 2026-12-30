# 第三人称移动和跟随相机

Alpha-2 的 `addThirdPerson` 把拖动视角、转身、移动和镜头避障交给同一个控制器。动作关卡可以边跑边瞄准，探索关卡可以在平台上等候、跳离。两者使用相同的[角色胶囊](PHYSICS.md)和[跨端输入](CONTROLS.md)。

## 在固定步中驱动

创建 `Game` 时传入 `touch: true, look: true, keys: { ShiftLeft: 'sprint' }`。下面的代码放在关卡构建函数内。把模型挂在直立的 `hero` 下，模型正面朝局部 +Z。默认方向键移动，空格跳跃，E 回正。触屏可用面板的按住按钮绑定 `sprint`。

```ts
import { addThirdPerson } from '@tide3d/engine/kits';

hero.position.set(0, 0.9, 6);
level.add(hero);
const body = level.character(hero, { speed: 5.6, jumpHeight: 1.36 });
const view = addThirdPerson(level, body, { distance: 5.15, height: 2.25 });

level.onInput('interact', () => view.recenter());
level.onInput('jump', () => {
  if (view.enabled) body.jump();
});
level.onTick(() => {
  view.update({ sprint: game.input.held('sprint') });
});
```

构造时定位 `game.camera`。每个固定步由游戏调用一次 `update`，返回控制器本身。它读取最近完成的物理位置，用 `body.walk` 提交本步移动，只修改角色根节点的 `rotation.y`。跳跃等按键边沿由游戏订阅。冲刺、闪避的时间窗口和体力消耗由游戏决定，移动期间仍然受碰撞约束。

## 组合移动和瞄准

在上面同一个回调中替换 `view.update`。假设 `lift` 是朝世界 −Z 运行的平台，`docked` 为到站状态，`enemy` 是本步选中的可选目标。

```ts
const brake = body.support === lift && !docked && body.worldPosition[2] <= lift.worldPosition[2] - 0.95;
const { moving, sprinting } = view.update({
  sprint: game.input.held('sprint'),
  face: enemy,
  filter: brake ? (x, z) => [x, Math.max(0, z)] : undefined,
});
```

- 默认读取 `game.input.axis()`，也可传 `axis: [x, z]`。相机前方是 `[0, -1]`。转换到世界 XZ 后，`filter` 可以限制某个方向，保留平台的物理随动。只读的 `moving` 和 `sprinting` 反映过滤后的移动意图。角色顶住墙时仍可能有移动意图。
- 默认朝移动方向转身。`face: false` 保留朝向，`face: enemy` 只转动角色，`lockOn: enemy` 还让镜头从角色背后看向目标，并覆盖本步的拖动与 `face`。两者接受 `Object3D` 或世界坐标 `Vector3`。下步省略即可解除锁定，并沿用当前偏航。
- `view.enabled = false` 提交一次水平刹车并冻结镜头。重力和平台继续模拟。暂停时一并屏蔽游戏自己订阅的动作。恢复后继续调用 `update`。退出关卡时自动 `dispose()`，旧控制器不能再使用。

## 调整镜头

| 创建选项 | 默认值 | 含义 |
| --- | --- | --- |
| `yaw` | 0 | 初始偏航，单位为弧度。零朝向 −Z |
| `distance`、`height` | 5.15、2.25 | 从胶囊中心算起的水平后退距离、垂直偏移 |
| `aimHeight`、`lookAhead` | 0.32、3.1 | 自由视角下瞄准点相对胶囊中心的高度和向前距离 |
| `heightRange` | `[0.35, 5]` | 垂直偏移范围。省略时自动扩展到包含初始高度 |
| `sensitivity` | `[5, 6]` | 向右拖一屏减去的弧度、向下拖一屏增加的高度 |
| `occlusion`、`clearance` | `true`、0.2 | 遇到碰撞体时缩距，沿相机臂额外留出空隙 |
| `cameraRadius` | `0` | 正值时沿相机臂扫过指定半径的球，单位与场景相同。默认只查中心射线 |
| `sprintMultiplier` | 1.65 | 冲刺速度倍率，最小值为 1 |

`view.yaw` 和 `view.height` 记录当前偏航和期望高度，`recenter()` 恢复初始值。控制器从首次更新开始沿胶囊中心上方 `aimHeight` 向期望机位查询障碍，跳过自身和传感器。命中时 `view.occluded` 为真，障碍移开后立即恢复距离。设置 `addThirdPerson(level, body, { cameraRadius: 0.35 })` 可以提前发现离轴的墙角。半径过大会让狭窄处镜头过近。球形近似不精确匹配相机的近裁面，两种方式都不会检测只有视觉网格的装饰。在 `onTick` 里调用 `view.update()` 时，以当前输入提交移动。完成物理结算、动画和 `afterPhysics` 姿态修正后，控制器读取角色位置、锁定目标与遮挡物，写入镜头。每个固定步最多应用一次排队的镜头更新。需要读取 `occluded`、拍照或覆盖机位时，使用 [`level.afterStep`](SCHEDULER.md)，可以先于控制器创建注册。不进行渲染插值。

在固定步之外调用 `view.update()` 会立即应用镜头。禁用、卸载或替换角色会取消待处理的跟随。

[通行与镜头专项](../../examples/clearance-lab/main.ts)内按 C 切换视角，按空格改变门宽。镜头半径始终为 0.7，独立于按 E 变更的货舱大小。

## 验证

在仓库根目录使用已构建的 Wasm 包执行 `node --test packages/engine/third-person.test.mjs`。这组逻辑测试覆盖视角、瞄准、避障、冲刺碰墙、平台跳离和关卡重开。真实窗口交互和画面另见[天穹突袭](../../examples/skybreak/README.md)。
