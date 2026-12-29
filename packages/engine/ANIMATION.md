# 角色动画与动作标记

Alpha-2 P0。角色跑动时可以出招，动作结束后根据最新输入回到跑步、跳跃或待机。[《天穹突袭》](../../examples/skybreak/main.ts)用同一套接口控制开火、受击和闪避。机关也能用循环状态表示待机，用单次动作表示开合，在指定位置播放卡扣声。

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
| `anim.set('run')` | 更新基础循环，有变化时返回 `true`。重复选择返回 `false`，保留播放位置。单次动作期间只更新 `base`。 |
| `anim.trigger('fire')` | 播放一次并返回 `true`，结束后从头播放最新的基础循环。只有更高的 `priority` 可以打断单次动作。被拒绝的调用返回 `false`，不会排队。 |
| `anim.state` 和 `anim.base` | 分别返回当前状态名和最新的基础状态名。开火时可能分别为 `fire` 和 `run`，对应的 `model.current` 为片段名 `Strike`。 |
| `anim.progress` | 当前这轮片段已播放的比例，循环时回到 0。 |
| `anim.dispose()` | 停止本次播放，恢复原姿态，取消固定步订阅。可重复调用。旧句柄保留最后读数，后续 `set` 和 `trigger` 均返回 `false`。 |

- 字符串 `'Run'` 等价于 `{ clip: 'Run' }`。单次动作需要 `once: true`。`speed` 为正倍速，默认 1。`priority` 默认为 0。进入某状态时用该状态的 `fade` 覆盖全局淡入秒数，默认 0.1 秒，0 表示直接切换。相同片段可在多个状态中使用。
- 片段需要正时长。缺失片段、初始状态非循环、无效速度和越界标记都会在创建时抛错，原有播放继续运行。用 `set` 播放单次动作或用 `trigger` 播放循环也会抛错。TS 可从内联表推断两组可用状态名。

## 动作标记和固定步

`markers` 把名字映射到 0 至 1 的片段位置。每次固定步更新骨骼后，按时间顺序发送越过的标记。同位置按表的枚举顺序发送。`onMarker({ state, marker, progress })` 里的 `progress` 是标记位置，`anim.progress` 是实际采样位置。标记 0 在第一次推进时发出，循环边界先发送上一圈的 1，再发送新一圈的 0。单次动作的末尾标记先于回到基础循环。

标记只来自当前状态。回调中切换当前状态、替换播放器或离开关卡，均会取消旧动作尚未派发的标记。淡出中的动作继续参与混合。命中、无敌帧、位移和冷却由玩法与物理决定，建议用标记同步声音、闪光等表现。动画使用 `game.onTick`，按注册顺序执行。若本步已更新过动画，新动作从下一步开始推进。勿额外更新混合器。

## 重开与资源归属

每个模型同时只有一个播放器。`model.play(name)` 接管循环播放，`model.stop()` 停止当前播放，重新创建动画机也会注销旧动画机。旧关卡稍后执行的 `dispose()` 不会停止新播放。跨关卡复用时，把模型加载放在关卡外，用 `level.whenReady` 避免在已退出或构建失败的关卡中挂载，交给 `level.own` 的是动画机。最终不用模型时调用 `model.dispose()` 释放导入资源。

角色物理挂在父节点，动画控制子树和骨骼。当前仅混合整段动画，不支持骨骼遮罩、分层射击或用动画轨迹驱动物理。沿用 [three.js r188 的 AnimationAction](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/src/animation/AnimationAction.js) 和 [AnimationMixer](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/src/animation/AnimationMixer.js)。同一模型的状态共用一个混合器，淡入时按当前权重继续过渡。状态选择和标记在 JS SDK 中实现，无需平台分支。

## 复验

在仓库根目录执行。Node 测试依赖已构建的 `target/tide3d-three`，使用真实混合器、测试片段和受控时间，检查动作姿态、优先级、标记顺序、重复进入 100 次和订阅清理。渲染和实际输入由游戏宿主另验。

```sh
node --test packages/engine/models.test.mjs
```
