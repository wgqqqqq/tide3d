# 自动分区与按需挂载

`WorldPartition` 适合有坐标清单的静态世界。只给出每个物件的 XZ 位置和构建所需的数据。第一次创建时 Rust 计算归属，每次跨格时只把新进入、切换精度或离开的格子交给脚本。移动物体继续由模拟器管理，可随时按当前位置查询格子，无需将它们添加到静态清单中。

## 一份清单，两档表现

在一个已经创建的关卡中，令 `level.root` 为世界坐标原点，`camera` 为无父变换的相机。每个占用格只需要一个构建函数。这里用 [StaticCluster](HLOD.md) 生成远景代理，也可返回自己的同步可释放对象。

```ts
import { StaticCluster, WorldPartition } from '@tide3d/engine';
import { BoxGeometry, Mesh, MeshStandardMaterial } from '@tide3d/three';

const towers = [
  { x: -14, z: 1, height: 4 },
  { x: 0, z: 2, height: 8 },
  { x: 13, z: 2, height: 5 },
];
const paint = level.own(new MeshStandardMaterial({ color: 0x557790 }));
const district = level.own(new WorldPartition({
  cellSize: 12, origin: [-6, -6], near: 0, far: 1, items: towers,
  mount(cell) {
    return level.use('tower/' + cell.key + '/' + cell.detail, (scope) => {
      const group = scope.own(new StaticCluster(scope.root));
      for (const { x, z, height } of cell.items) {
        const wall = group.own(new BoxGeometry(2, height, 2, 2, 2, 2));
        const mesh = new Mesh(wall, paint);
        mesh.position.set(x, height / 2, z);
        group.add(mesh);
      }
      group.build(cell.detail);
      return scope;
    });
  },
}));
district.update(camera.position);
level.onTick(() => district.update(camera.position));
```

相机有父级时使用 `camera.getWorldPosition(target)`。若关卡根节点自身带变换，请先把观察点转换至与清单相同的坐标系。

## 单位、切换与释放

- 格子索引按 `floor((point - origin) / cellSize)` 计算，原点默认为 `[0, 0]`。原点是零号格的下界。半径单位为整格，取 X、Z 距离的最大值，边缘与对角均包含在内。空格不会触发创建。每个物件按登记时的点归属单一格，跨格建筑需按锚点和包围范围预留足够半径。
- 默认 `near = 0`，`far = max(1, near)`。支持 `0 <= far <= 255` 且 `-1 <= near <= far`。仅保留中心格可用 `{ near: 0, far: 0 }`。全景时可调用 `district.update(camera.position, { near: -1, far: 4 })`，本次只挂远景。下一次省略参数恢复默认值。
- `cell.key` 是 `"x,z"`，`cell.x`、`cell.z` 是整数索引。物件保留输入次序。清单复制数组并借用元素，坐标变化不会使索引重建。避免在清单和闭包中长期保留高精度网格、材质等资源。
- `district.cellAt(position)` 接受 `{ x, z }`、三维向量或 `[x, z]`，返回稳定格键，未挂载位置也可以查询。模拟器、导航和存档可独立于格子存在。跨区运动不能依赖场景节点的生灭。
- 先创建所有新表示，再释放退出或被替换的表示。替换期间近景与远景短时共存，因此示例组件的 ID 同时包括格键和精度。每次挂载返回一个独占的可释放对象。示例由格子管理组件，组件持有构建器，构建器持有私有几何，关卡持有共享材质。
- 创建失败时已创建的新句柄逆序释放，旧视图保持有效，下一次更新可重试。构建函数返回前发生的异常由函数自己清理，示例使用 `level.use` 自动处理。析构失败时仍尝试清理其他对象，已发布的新视图保留。回调和析构均须同步，不能重入同一分区。
- `district.stats` 返回当前 `near` 和 `far` 格键列表，以及累计已提交挂载量 `loaded`、退役量 `retired`、视图变更量 `updates`。这些是表现层生命周期计数，不能推断显存占用或驱动释放时间。

## 运行边界

纯 Rust 可使用 [PartitionIndex](../../crates/tide3d-world/src/partition.rs) 的 `new`、`cell_at`、`view`、`changes`。保留上次成功发布的 `CellView`，按需比较新旧视图。索引只存格键和条目序号，可供多个独立视图共享。跨格后按 X 再 Z 顺序查询窗口内已占用格，在新视图变化之后列出旧视图退出项。跳跃到远处无需访问途经的格子。

JS 接口每个实例绑定一个观察点。视点同格且半径不变时不会访问 Rust、遍历清单或重建表示。切换时每个变化格通过一个批量包传递条目序号。生成型无限地形可继续使用 [streamCells](README.md#代码生成的地块)，依赖异步资源、预加载和预算的区域可使用 [AssetStream](STREAMING.md)。

在仓库根目录无头验证。

```sh
cargo test -p tide3d-world --lib partition
node tools/three/build.mjs
node --test packages/engine/partition.test.mjs packages/engine/hlod.test.mjs
```
