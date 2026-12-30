# 可独立挂载和移除的关卡组件

`level.use(id, setup)` 在当前关卡调用一次同步函数，直接返回函数的结果。组件无需继承基类。把固定步、输入、存档和资源注册在传入的 `scope` 上，就可以单独拆掉这组行为。

## 一组可复用的行为

假设已有 [Game](README.md) 实例 `game` 已安装 `levels`，并且有已绑定的 `hide` 输入。下面的函数接收普通 three 风格对象。它也可以接收已经带有网格和材质的模型。

```ts
import { Group } from '@tide3d/three';
import type { Object3D } from '@tide3d/three';
import type { ComponentScope } from '@tide3d/engine';

function rotor(node: Object3D) {
  return (scope: ComponentScope) => {
    scope.add(node);
    scope.onTick(({ delta }) => { node.rotation.y += delta; });
    scope.persist({
      save: () => node.rotation.y,
      restore: (angle: number) => { node.rotation.y = angle; },
    });
    scope.inspect(() => ({ angle: node.rotation.y }));
    return node;
  };
}

game.levels.add('gallery', level => {
  const stand = level.use('stand', rotor(new Group()));
  stand.position.x = 3;
  level.onInput('hide', () => level.remove('stand'));
});
game.levels.go('gallery');
```

`game.snapshot().components?.stand` 按需读取角度。保存游戏时写入的只有角度数值。关卡正常切换时先保存再卸载，再次进入会在注册 `persist` 时同步恢复。

## 生命周期与所有权

| 需求 | API 和约定 |
| --- | --- |
| 每步模拟 | `scope.onTick(fn)` 在物理前执行，`scope.afterPhysics(fn)` 在物理、事件和动画之后执行。[`scope.afterStep(fn)`](SCHEDULER.md) 在镜头跟随后执行。`scope.onReady(fn)` 只在下一次模拟提交后执行一次 |
| 订阅输入 | `scope.onInput(action, fn)`、`scope.onRelease(action, fn)`。输入和固定步订阅都能用返回的函数提前取消 |
| 场景与物理 | `scope.add(node)` 接管无父节点的对象，卸载时从场景移除。`scope.register(id, node, tags)` 只管理查询索引。`scope.actor(node)` 挂行为，已有父节点的对象保持原位。`scope.body(node, options)` 管理本次创建的物理体 |
| 资源 | `scope.own(resource)` 接管一个有 `dispose()` 的独占资源。共享资源应交给组件一个[租用句柄](STREAMING.md)。移除场景节点不会顺带销毁共享材质和几何体 |
| 可观察状态 | `scope.inspect(read)` 的结果按组件 ID 放到 `game.snapshot().components`。只返回 JSON 数据，修改快照不影响模型 |
| 持久状态 | `scope.persist({ save, restore })` 使用组件 ID 作为关卡存档键。用同步函数保存和恢复 JSON 数据，恢复时收到存档副本 |
| 外部订阅与自定义清理 | `scope.onLeave(cleanup)` 注册同步清理函数。各项按注册的逆序释放，返回 Promise 或抛出异常都会记为错误。其余清理照常执行，最后抛出 `AggregateError`。直接调用 `level.onLeave` 也遵守此约定 |

- 同一关卡内组件 ID 必须唯一。与直接注册的 `level.inspect` 或 `level.persist` 使用相同键时，相应注册会拒绝覆盖。挂载或恢复失败时自动撤销本次在 `scope` 上的注册，保留原存档供重试。应用直接修改的外部对象由应用自行还原。
- `level.remove(id)` 当场卸载指定组件并撤销其存档项。再次挂载同一 ID 会从新模型开始。若该 ID 当前没有组件，返回 `false`。需要保留已写入的游戏进度时使用正常关卡切换。
- `scope.dispose()` 只卸载本次挂载的实例，可重复调用。将它传给延迟执行的外部回调时，旧回调无法卸载同名的新组件。失效的 scope 无法再注册行为。
- 按组件管理的内容要通过 `scope` 注册。直接通过 `level` 注册的内容留到关卡结束。异步加载请使用 `level.whenReady(resource, value => { level.use(...); })`，在回调中同步组装。

## 内置组件的 ID

`addNPC` 和 `level.zone` 由核心提供。下表其余装配函数从 `@tide3d/engine/kits` 导入，共用这套生命周期。例如 `addClock(level, 'day')` 可以用 `level.remove('clock:day')` 卸载。内置观测项仍按类别分组，时钟数据位于 `game.snapshot().clocks?.day`。

| 装配函数 | 组件 ID |
| --- | --- |
| `addTrade`、`addLogistics`、`addSettlement` | `trade:<id>`、`logistics:<id>`、`settlement:<id>` |
| `addClock`、`addRPG`、`addBuildSite` | `clock:<id>`、`rpg:<id>`、`build:<id>` |
| `addNPC`、`addEscort`、`addParty`、`level.zone` | `npc:<id>`、`escort:<id>`、`party:<id>`、`zone:<id>` |

`addCombat` 和 `addThirdPerson` 使用关卡托管的匿名实例。要指定可移除的组件 ID，可在 `level.use` 中用 `scope.own` 接管独立创建的模型。只调用模型自身的 `dispose()` 不会移除已绑定的固定步和存档注册。
