# 从 GLB 和关卡清单摆放场景

在建模工具里给复用的静态物件命名，导出 GLB。用一份 JSON 或 TS 对象记录摆放、标签和碰撞体。运行时拿到的每个摆放点都是 `Group`，能继续 `add` 子物体、改朝向和绑定角色。

## 在一个关卡里加载和卸载

先选资源所有者。只在当前关卡使用时调用 `level.loadScene(layout, files)`。要跨关卡保留相同的几何、材质和纹理时，使用下节的 `game.loadScene`。

以下是单个展品的最小用法。假设 `kit` 是构建器导入的 [GLB](../../examples/skybreak/kit.glb) 字节，`unload` 已在 `game` 中绑定输入。

```ts
game.levels.add('gallery', (level) => {
  const layout = {
    version: 1,
    nodes: [{ id: 'exhibit', asset: 'kit', node: 'Wasp' }],
  };
  level.loadScene(layout, { kit }).then((stage) => {
    if (!stage || stage.disposed) return;
    stage.get('exhibit').rotation.y = 0.2;
    level.onInput('unload', () => stage.dispose());
  }).catch((error) => console.error(error));
});
game.levels.go('gallery');
```

关卡构建函数保持同步，加载完成后再访问场景。`level.loadScene` 由当前关卡独占这次导入。每次调用都会建立一份新资源。同一清单中，多处引用同一个文件键只会解析一次。并发加载使用相同 ID 时，先成功挂载的实例保留，后到的请求因重复 ID 失败。需要替换时先卸载原实例。

| 事件 | 结果 |
| --- | --- |
| 关卡仍在，加载成功 | Promise 返回已挂载的 `SceneInstance`，可按 ID 和标签查询。碰撞体随下一次物理提交生效 |
| 关卡仍在，加载或绑定失败 | 回收这次导入、已挂载的节点和碰撞体，Promise 拒绝。调用方可更正清单并重试。之前的其他实例保持原样 |
| 已退出或关卡构建失败后才返回 | Promise 返回 `undefined`，已解码资源自动释放。底层解码可继续完成 |
| 手动 `stage.dispose()` 或关卡退出 | `stage.disposed` 为真，清单声明的节点、注册和碰撞体被移除，可重用 ID。重复卸载没有副作用 |

`stage.dispose()` 管理清单创建的内容。自行添加的别名、输入、定时回调或单独绑定的角色仍由各自的调用方或关卡管理。卸载后不要从旧实例读取节点。回调里可用 `stage.disposed` 跳过已经卸载的实例。

[模型展台](../../examples/scene-lab/README.md)演示两个模型之间的切换、故障重试和加载中退场。

## 跨关卡复用静态部件

以下例子用了[天穹突袭的静态零件](../../examples/skybreak/kit.glb)。假设已有 `game`，`kit` 是构建器导入的 GLB 字节。

```ts
import type { SceneLayout } from '@tide3d/engine';
import { addThirdPerson } from '@tide3d/engine/kits';

const layout = {
  version: 1,
  nodes: [
    { id: 'player', at: [0, 0.9, 0] },
    { id: 'deck', at: [0, -0.25, 0], body: { type: 'kinematic', size: [6, 0.5, 5] } },
    { id: 'left', asset: 'kit', node: 'Beacon', at: [-4, 0, 0], tags: ['lamp'] },
    { id: 'right', asset: 'kit', node: 'Beacon', at: [4, 0, 0], tags: ['lamp'] },
  ],
} satisfies SceneLayout;

const yard = game.loadScene(layout, { kit });
game.levels.add('yard', (level) => {
  level.whenReady(yard, (asset) => {
    const stage = asset.spawn(level);
    const hero = level.character(stage.get('player'));
    const rig = addThirdPerson(level, hero);
    const deck = stage.kinematic('deck');
    level.onTick(({ tick }) => {
      rig.update();
      deck.moveTo(Math.sin(tick / 60), -0.25, 0);
      for (const lamp of level.query('lamp')) lamp.rotation.y += 0.01;
    });
  });
});
game.levels.go('yard');
```

此例只画两盏灯。出生点和平台都是空节点，需另加角色和甲板外观。若关卡依赖全部模型，先等待资源再进入，参考[游戏入口](../../examples/skybreak/main.ts)。若资源允许延后挂载，`level.whenReady` 会跳过已离场的关卡。

## 如何改关卡

- 用 `import layout from './ridge.json'` 导入[完整布局](../../examples/skybreak/ridge.json)。类型检查时开启 `resolveJsonModule`。也可直接写 TS，用 `satisfies SceneLayout` 检查字面量。
- `id` 在本关内唯一。`asset` 是传给 `loadScene` 的文件键名。`node` 在该文件内只能命中一次，省略时引用全部场景。选中子树会保留其本地变换，祖先变换需先烘焙。骨骼模型使用 `game.models.load` 和[角色动画](ANIMATION.md)。
- `at` 是相对关卡根的坐标。`rotation` 是 XYZ 弧度，`scale` 的三个分量必须为正数。模型变换由外层组控制。`body.size` 单独声明轴对齐的世界尺寸，旋转或缩放外观不会改变碰撞盒。`body.type` 可以是 `static` 或 `kinematic`。静态坡面另设 `collider: 'ramp'` 和 `uphill: '-z'` 等[方向](PHYSICS.md)。
- `stage.get(id)` 取节点，`stage.body(id)` 取物理句柄，`stage.size(id)` 复制尺寸。`stage.kinematic(id)` 校验平台类型。`level.find(id)` 和 `level.query(tag)` 也可查询。清单错误会带上 `TIDE_SCENE_ASSET` 和节点或字段位置。模型解析异常沿用加载器错误。
- 每次 `loadScene` 对每个引用的文件键只解码一次。多次 `spawn` 共享几何、材质和纹理。局部改色前复制材质并单独管理副本。在同一关卡多次摆放需避免 ID 重名。关卡退出时实例和碰撞体自动移除，旧句柄失效。
- 布局持有解码得到的模型。多个文件名返回同一模型对象时只释放一次。中途失败会回收本次已认领的模型，即使某个清理回调抛错也会继续清理其他模型。需要多个关卡复用时，共享同一份 `SceneAsset`，或通过 [AssetStream](STREAMING.md) 管理其租约。
- `asset.active` 是活跃实例数，`asset.assetCount` 是已加载的文件数。重开时直接复用 `asset`。不再需要此布局时调用 `asset.dispose()`，会立即禁止新实例，等最后一个实例离场才释放共享资源。当 `level.whenReady` 跳过已离场的关卡时，`game.loadScene` 创建的共享资源仍由发起加载的代码管理。

## 让闸门同时控制通行和碰撞

`level.barrier` 接受普通 `Object3D`、已挂载的 GLB 节点或独立的碰撞代理。假设场景清单里已有 `toll` 节点，未声明 `body`，它的中心对应导航格 `[6, 2]`。在挂载后注册一次即可。

```ts
const door = stage.get('toll');
const gate = level.barrier(door, {
  size: [0.8, 1.36, 1.32],
  grid,
  cells: [[6, 2]],
});
level.onInput('interact', () => {
  if (stage.disposed) return;
  gate.setEnabled(!gate.enabled);
  door.visible = gate.enabled;
});
```

- `enabled` 默认为 `true`，表示封路。仅需要碰撞时可同时省略 `grid` 和 `cells`。[导航网格](NAVIGATION.md)立即更新，新碰撞体在下一次固定步提交后可供 Rust 查询，已移除的碰撞体会被立即过滤。开门动画与可见性由游戏控制。
- 静态盒以对象的世界位置为中心，`size` 指定完整尺寸，默认与世界轴对齐。若模型原点在地面，可用 `door.add(proxy)` 添加居中的空组，再调用 `level.barrier(proxy, …)`。同一对象只能绑定一个物理体。
- 绑定时位于场景实例内的节点及其子节点会随 `stage.dispose()` 解除阻挡。独立代理随关卡退出释放。需要提前移除时调用 `gate.dispose()`，可重复调用。重新挂载场景后给新节点创建新闸门。

[双桥邮差](../../examples/barrier-lab/README.md)演示同一张地图上的 GLB 闸门与程序化闸门，以及信使在绕行、等待和恢复通行之间的切换。
