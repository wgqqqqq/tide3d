# 从 GLB 和关卡清单摆放场景

在建模工具里给复用的静态物件命名，导出 GLB。用一份 JSON 或 TS 对象记录摆放、标签和碰撞体。运行时拿到的每个摆放点都是 `Group`，能继续 `add` 子物体、改朝向和绑定角色。

以下例子用了[天穹突袭的静态零件](../../examples/skybreak/kit.glb)。假设已有 `game`，`kit` 是构建器导入的 GLB 字节。

```ts
import type { SceneLayout } from '@tide3d/engine';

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
    const rig = level.thirdPerson(hero);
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
- `asset.active` 是活跃实例数，`asset.assetCount` 是已加载的文件数。重开时直接复用 `asset`。不再需要此布局时调用 `asset.dispose()`，会立即禁止新实例，等最后一个实例离场才释放共享资源。已取消挂载的异步资源仍由发起加载的代码管理。
