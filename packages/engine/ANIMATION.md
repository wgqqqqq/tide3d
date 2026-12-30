# 角色动画与动作标记

Alpha-2 P0。角色跑动时可以出招，动作结束后根据最新输入回到跑步、跳跃或待机。[《天穹突袭》](../../examples/skybreak/main.ts)用同一套接口控制开火、受击和闪避。机关也能用循环状态表示待机，用单次动作表示开合，在指定位置播放卡扣声。

## 单独播放

已有 `Object3D` 和 `AnimationClip[]` 时，直接创建播放器。传入经过的秒数，调用方可以选择固定步、离线采样或自己的循环。无需 `Game`、物理、GLB 解码器或渲染器。

```ts
import { AnimationPlayer } from '@tide3d/engine';
import { AnimationClip, Group, NumberKeyframeTrack } from '@tide3d/three';

const gate = new Group();
const lift = new AnimationClip('Lift', 1, [
  new NumberKeyframeTrack('.position[y]', [0, 1], [0, 2]),
]);
const player = new AnimationPlayer(gate, [lift]);
player.play('Lift').update(0.25);
console.log(gate.position.y); // 0.5
player.dispose(); // 恢复初始姿态，节点和资源仍归调用方
```

`player` 和下文的 `model` 共用播放、混合、标记、骨骼挂点和 IK 接口。`stop()` 可以重新播放，`dispose()` 结束播放器的生命周期。每个根节点同时只允许一个活跃播放器。

需要解析 GLB 时，宿主需提供 `parseGLB`。用 `await new Models().load(bytes)` 得到手动推进的模型。自定义时钟可以传入 `new Models(sample => clock.subscribe(sample))`，订阅函数返回取消订阅的函数，每次调用 `sample(delta)` 传入秒数。使用 `game.models` 时已有引擎时钟，重复调用 `model.update(delta)` 会抛错。

## 在关卡里使用

假设 `game` 已创建，`suit` 来自 [aviator.glb](../../examples/skybreak/aviator.glb)，`attack` 和 `dodge` 已绑定输入。示例在关卡中提供了一个位于地面上方 0.9 的角色，地面、相机和照明由场景提供。

```ts
import { Group } from '@tide3d/three';

const pilot = game.models.load(suit);
game.levels.add('ridge', (level) => {
  const hero = new Group();
  hero.position.y = 0.9;
  level.add(hero);
  const body = level.character(hero);

  level.whenReady(pilot, (model) => {
    model.scene.position.y = -0.9;
    hero.add(model.scene);
    level.onLeave(() => hero.remove(model.scene));

    const anim = level.own(model.animator({
      idle: 'Idle',
      run: 'Run',
      jump: 'Jump',
      fire: { clip: 'Strike', once: true, speed: 2, markers: { report: 0.16 } },
      dash: { clip: 'Dash', once: true, priority: 1 },
    }, {
      fade: 0.055,
      onMarker: ({ marker }) => {
        if (marker === 'report') game.audio.playAt('hit', hero);
      },
    }));

    level.onInput('attack', () => anim.trigger('fire'));
    level.onInput('dodge', () => anim.trigger('dash'));
    level.onInput('jump', () => body.jump());
    level.onTick(() => {
      const [x, z] = game.input.axis();
      body.walk([x, z]);
      anim.set(!body.grounded ? 'jump' : x || z ? 'run' : 'idle');
    });
    level.inspect('pose', () => ({
      state: anim.state, base: anim.base, progress: anim.progress, clip: model.current,
    }));
  });
});
```

## 切换与打断

| 调用 | 效果 |
| --- | --- |
| `model.animator(states, options?)` | 先检查整张表，再替换旧播放器。立即播放 `options.initial` 指定的循环，默认使用表中第一个循环。状态名由游戏定义，片段名与 GLB 中的名字一致。 |
| `anim.set('run')` | 更新基础循环，有变化时返回 `true`。重复选择返回 `false`，保留播放位置。全身单次动作期间只更新 `base`，分层动作期间立即切换底层循环。 |
| `anim.trigger('fire')` | 播放一次并返回 `true`，全身动作结束后从头播放最新的基础循环，带 `mask` 的动作保留基础循环进度。只有更高的 `priority` 可以打断单次动作。被拒绝的调用返回 `false`，不会排队。 |
| `anim.state` 和 `anim.base` | 分别返回当前状态名和最新的基础状态名。开火时可能分别为 `fire` 和 `run`，对应的 `model.current` 为片段名 `Strike`。 |
| `anim.progress` | 当前这轮片段已播放的比例，循环时回到 0。 |
| `anim.dispose()` | 停止本次播放，恢复原姿态，取消固定步订阅。可重复调用。旧句柄保留最后读数，后续 `set` 和 `trigger` 均返回 `false`。 |

- 字符串 `'Run'` 等价于 `{ clip: 'Run' }`。单次动作需要 `once: true`。`speed` 为正倍速，默认 1。`priority` 默认为 0。进入某状态时用该状态的 `fade` 覆盖全局淡入秒数，默认 0.1 秒，0 表示直接切换。相同片段可在多个状态中使用。
- 片段需要正时长。缺失片段、初始状态非循环、无效速度和越界标记都会在创建时抛错，原有播放继续运行。用 `set` 播放单次动作或用 `trigger` 播放循环也会抛错。TS 可从内联表推断两组可用状态名。

## 挂点和分层动作

角色可以跑步时挥动信号棒，也可以一边走路一边挥手打招呼。模型骨架决定关节名。下面的片段放在 `level.whenReady` 里，`pilot` 是已挂到关卡的飞行员，`baton` 是自己的 `Object3D`。先把棒的握把放在局部原点，按握持姿势微调棒的局部变换。

```ts
const grip = level.own(pilot.mount('Skeleton_arm_joint_R__3_', baton));
const motion = level.own(pilot.animator({
  run: 'Run',
  idle: 'Idle',
  swing: { clip: 'Strike', once: true, mask: 'Skeleton_torso_joint_2', fade: 0.08 },
  hurt: { clip: 'Hurt', once: true, priority: 1 },
}));
level.onInput('attack', () => motion.trigger('swing'));
level.onInput('interact', () => grip.dispose());
```

- `model.bone(name)` 返回导入的 `THREE.Bone`，可以用 `bone.getWorldPosition(target)` 读位置。用 `model.scene.traverse(node => { if (node instanceof Bone) console.log(node.name) })` 枚举骨骼，`Bone` 从 `@tide3d/three` 导入。名字使用导入后的精确拼写。
- `model.mount(name, object)` 将对象加到关节下，保留局部变换。返回的 `BoneMount` 调用 `dispose()` 可拆下挂件。关节与挂件的资源分别管理，拆下或销毁模型都不会销毁外部挂件。手动换父节点后旧句柄失效。未知关节会抛错。
- `mask` 只用于 `once: true`。只覆盖这根骨骼及其后代中当前片段有关键帧的轨道。腿部、未命中的手指等沿用基础循环。传入没有匹配轨道的关节会在创建时抛错。按动作的 `fade` 秒数淡入，结束时从最后姿态按相同秒数淡回仍在运行的基础循环。播放中 `motion.set('idle')` 也可直接换底层动作。
- 省略 `layer` 时，所有蒙版动作共用一个默认层。该层有动作播放时，后台基础循环的标记会跳过，切回后不会补发。可按下节给不同部位命名以便组合。

## 多层动作和完成事件

例如让角色一边移动一边用右手敲击、左手摇杆。把 `layer` 加到带骨骼蒙版的单次动作，和原来一样调用 `trigger`。

```ts
const anim = level.own(pilot.animator({
  idle: 'Idle',
  run: 'Run',
  hammer: {
    clip: 'Hurt', once: true, layer: 'right', mask: 'Skeleton_arm_joint_R',
    markers: { contact: 0.35 },
  },
  crank: {
    clip: 'Strike', once: true, layer: 'left', mask: 'Skeleton_arm_joint_L__4_',
    speed: 0.5,
  },
  flinch: { clip: 'Hurt', once: true, priority: 2 },
}, {
  onMarker: ({ marker }) => {
    if (marker === 'contact') game.audio.play('hit');
  },
  onFinish: name => console.log('finished', name),
}));
level.onInput('jump', () => {
  anim.trigger('hammer');
  anim.trigger('crank');
});
```

- 每个命名层独立计时。相同层内只允许更高 `priority` 的动作打断。全身动作需要超过所有活跃单次动作的优先级，才会一起打断它们。蒙版动作要打断全身动作，同样需要更高优先级。
- 多层同时播放时，`anim.state` 和 `anim.progress` 显示最后触发且仍活跃的单次动作。用 `anim.progressOf('crank')` 获取指定状态的进度，未播放、只剩淡出或已经销毁时返回 `undefined`。进度 0 是刚开始播放。可单独查询仍在后台播放的循环。
- 各命名层和基础循环分别发出自己的标记。固定步内先处理基础层，接着按每个层在状态表中首次出现的顺序处理。不同层覆盖同一关节的同一属性时，后声明的层按当前混合权重覆盖前面的层。优先给左右臂等独立部位分层。
- 自然结束先发末尾标记，再切回基础动作或开始淡出，最后调用一次 `onFinish(name)`。打断、停止和离开关卡不会触发该完成回调。
- 当前沿用 GLTFLoader 直接命名的关节轨道。实现为替换混合，尚未支持加法动画、命名层循环或根运动驱动物理。

## 手脚对齐与两段式 IK

`reach` 让两段相连的骨骼调整朝向，把手腕对齐到拉杆，或把脚踝贴合台阶目标。使用末端的骨骼名，父关节为肘或膝，上一级是肩或髋。用世界位置表示目标和可选的弯曲参考点 `pole`。目标超出可达范围时，肢体在最近可达位置停下，返回 `false`，其余情况返回 `true`。

```ts
import { Vector3 } from '@tide3d/three';

// lever 是世界中的可交互物件。
const goal = new Vector3();
const elbow = new Vector3();
level.afterPhysics(() => {
  lever.getWorldPosition(goal);
  pilot.bone('Skeleton_arm_joint_R').getWorldPosition(elbow);
  elbow.y -= 0.75;
  pilot.reach('Skeleton_arm_joint_R__3_', goal, { pole: elbow });
});
```

调用顺序很重要。先采样动画、调整角色的外观和目标，再在同一固定步执行 `reach`。修正只改变两个关节的朝向。下次采样或停止播放前会自动恢复。没有播放器时可以用 `pilot.resetReach()` 撤掉本轮全部修正。适用于正等比缩放、非零骨长的连续骨链。不会自动限制关节角度、执行碰撞检测或改变角色刚体。目标或参考点应为有限的 `Vector3`。

## 复用角色

```ts
const first = await game.models.load(suit);
const second = first.clone();
second.scene.position.x = 2;
first.play('Idle');
second.play('Run');
game.scene.add(first.scene, second.scene);
```

`model.clone()` 复制导入的节点及当前姿态，重绑骨架，实例拥有独立的播放器。新实例不继承挂件、输入回调和播放进度。几何、材质、纹理与动画片段共享，修改共享材质会影响所有角色。需要独立外观时自行克隆材质并负责释放。每个实例用完后都调用 `dispose()`，最后一个实例退出时释放导入的共享资源。只对骨架仍完整保存在模型内的 GLB 使用该接口。参考固定版本的 [SkeletonUtils.clone](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/jsm/utils/SkeletonUtils.js#L384-L426)。

## 动作标记和固定步

`markers` 把名字映射到 0 至 1 的片段位置。每次固定步更新骨骼后，按时间顺序发送越过的标记。同位置按表的枚举顺序发送。`onMarker({ state, marker, progress })` 里的 `progress` 是标记位置，`anim.progress` 是实际采样位置。标记 0 在第一次推进时发出，循环边界先发送上一圈的 1，再发送新一圈的 0。单次动作的末尾标记先于回到基础循环。

同一层只有当前状态派发标记。回调中切换当前状态、替换播放器或离开关卡，均会取消旧动作尚未派发的标记。淡出中的动作继续参与混合。命中、无敌帧、位移和冷却由玩法与物理决定，建议用标记同步声音、闪光等表现。

自动播放时，`onTick` 收集输入和动作意图，物理提交和接触事件完成后才推进动画，随后执行 `afterPhysics`。在此阶段做 IK 或读关节位置，即使先注册回调再创建模型也能看到当步姿态。第三人称镜头在这些修正之后跟随。使用 [`afterStep`](SCHEDULER.md) 读取最终机位。创建或切换动作会立即采样起始姿态。进入 `onTick` 前已订阅的播放器每步推进一次，在 `onTick` 或物理回调中新建的订阅从下一步开始推进。停止播放或释放后，旧时钟回调不会再写入节点。

## 重开与资源归属

每个模型同时只有一个播放器。`model.play(name)` 接管循环播放，`model.stop()` 停止当前播放，重新创建动画机也会注销旧动画机。旧关卡稍后执行的 `dispose()` 不会停止新播放。跨关卡复用时，把模型加载放在关卡外，用 `level.whenReady` 避免在已退出或构建失败的关卡中挂载，交给 `level.own` 的是动画机。最终不用模型时调用 `model.dispose()` 释放导入资源。

模型负责导入的几何、材质、纹理和骨架。不要把这些对象再次交给 `level.own()`，重复认领会立即抛错。克隆体持有共享资源直到最后一个实例销毁。若自定义属性在还原姿态时抛错，停止操作仍撤销订阅、释放位置并丢弃旧混合器。销毁时会继续尝试其余清理，最后以 `AggregateError` 汇报失败。

角色物理挂在父节点，动画控制子树和骨骼。位置轨道（包括 `.position[x]` 和命名子节点）与刚体不能同时写同一个节点的局部位置。后注册的一方会抛出 `TIDE_POSITION_OWNER`，先前的绑定继续生效。仅旋转的动作可以与位置绑定共存。动画机预先保留整张状态表内的目标，普通 `play()` 会在淡出结束时释放不再使用的位置。切换骨架或重命名轨道目标前先 `stop()`。

沿用 [three.js r188 的 AnimationAction](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/src/animation/AnimationAction.js) 和 [AnimationMixer](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/src/animation/AnimationMixer.js)。同一模型的状态共用一个混合器。创建动画机时按遮罩覆盖范围把基础轨道分组，淡入时只衰减命中轨道的权重。状态选择和标记在 JS SDK 中实现，无需平台分支。

## 复验

在仓库根目录执行。Node 测试依赖已构建的 `target/tide3d-three`，使用真实混合器、测试片段和受控时间，检查动作姿态、优先级、标记顺序、重复进入 100 次和订阅清理。渲染和实际输入由游戏宿主另验。

```sh
node --test packages/engine/animation.test.mjs packages/engine/animation-physics.test.mjs packages/engine/models.test.mjs
node tools/three/sdk-usage.mjs motion-lab rigging-lab
node tools/three/reference/motion-lab.mjs all
node tools/three/reference/rigging-lab.mjs all
```


[Motion Lab](../../examples/motion-lab/README.md) 用同一份 GLB 对照真实手臂和腿部关节旋转。[Dynamo](../../examples/rigging-lab/README.md) 验证双手独立动作、回调、触及移动目标和超出臂长时的处理。最后两条命令需要已构建的 Web 与 macOS 宿主。
