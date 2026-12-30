# 自动分区与按需挂载

`WorldPartition` 适合有坐标清单的静态世界。只给出每个物件的 XZ 位置和构建所需的数据。第一次创建时 Rust 计算归属，每次跨格时只把新进入、切换精度或离开的格子交给脚本。移动物体继续由模拟器管理，可随时按当前位置查询格子，无需将它们添加到静态清单中。

准备过程返回 Promise 或需要资源预算时，请使用 [streamPartition](#异步准备与总预算)。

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

同步和异步接口的每个实例绑定一个观察点。视点同格且半径不变时不会访问 Rust、遍历清单或重建表示。切换时所有变化格通过一个批量包传递条目序号。生成型无限地形可继续使用 [streamCells](README.md#代码生成的地块)，依赖异步资源、预加载和预算的区域可使用 [AssetStream](STREAMING.md)。

在仓库根目录无头验证。

```sh
cargo test -p tide3d-world --lib partition
node tools/three/build.mjs
node --test packages/engine/partition.test.mjs packages/engine/hlod.test.mjs
```

## 异步准备与总预算

`streamPartition` 使用同一套 Rust 空间索引。适合准备下一格时仍需继续运行模拟、限制同时加载数，或在有限预算内优先显示最近物件的场景。把资源读取和解码放进 `load`，返回的结果先由流持有。只有当前视图仍需要它时才执行同步 `mount`。移动相机后继续调用 `update` 即可。

本地 PNG、JPEG 或 WebP 可直接写成 `load: (cell, request) => loadTexture(cell.items[0].image, request)`，见[后台解码纹理](STREAMING.md#后台解码纹理)。

下面是一段可用于关卡的装配函数，`read` 由项目提供。它返回每次请求独占的几何体。每份几何描述当前格子的完整布局，坐标已经相对关卡原点。

```ts
import { streamPartition, type Level } from '@tide3d/engine';
import { Mesh, MeshStandardMaterial, type BufferGeometry, type Camera } from '@tide3d/three';

function terrain(
  level: Level,
  camera: Camera,
  tiles: { x: number, z: number, id: string }[],
  read: (id: string, detail: 'near' | 'far') => Promise<BufferGeometry>,
) {
  const paint = level.own(new MeshStandardMaterial({ color: 0x84a79a }));
  const grid = level.own(streamPartition({
    items: tiles, cellSize: 32, near: 1, far: 2,
    concurrency: 2,
    budgetBytes: 12 * 1024 * 1024,
    bytes: cell => cell.items.length * (cell.detail === 'near' ? 524288 : 65536),
    load(cell) {
      // 这份清单每格登记一块地形。
      return read(cell.items[0].id, cell.detail);
    },
    mount(cell, geometry) {
      const node = new Mesh(geometry, paint);
      level.root.add(node);
      return { dispose: () => node.removeFromParent() };
    },
  }));
  grid.update(camera.position);
  level.onTick(() => grid.update(camera.position));
  return grid;
}
```

### 选择、替换和回收

- 每次 `update` 只在观察格或半径变化时请求规划，返回布尔值表示是否重新规划。按距观察中心的格距从近到远选择，等距时按 X 再 Z。超过剩余预算的格子先跳过，`stats.deferred` 记录个数。增加 `grid.budgetBytes` 可立即重新调度。
- `bytes` 可为固定整数或按格计算的函数。设定预算时必填。它表示一个表现从准备到释放期间占用的估算字节，应包含必要的暂存空间。新请求先预留，再开始准备。等待中的请求包含已取消但尚未结束的操作，仍占用预算及并发槽。调低预算后，已发出的请求可能暂时超出新上限，预留归还后才会恢复调度。
- 近远景切换时若有预算同时容纳两份表现，先挂好新的再退掉原来的。此时准备失败仍保留旧表现。余量不足时先卸旧，可能短暂留白。离开外圈立即退役。挂载句柄先释放，其次是加载结果的 `dispose?.()`。共享材质等交给外层关卡。复用 [AssetStream](STREAMING.md) 时可直接在 `load` 返回 `ref.acquire()`，挂载端读取 `lease.value`，退出时流自动归还租约。共享缓存另行计费。
- 加载器的第二个参数 `request` 提供 `cancelled` 和 `onCancel(abort)`，用于提前中止可取消的工作。即使加载器忽略取消，迟到的结果也会直接释放。不要在加载器里改场景或推进模拟。加载、挂载和释放回调内不得重入调度。
- `grid.stats.near` 和 `far` 是已挂载的格子。`running` 和 `queued` 是在途和待调度数量，`bytes = residentBytes + reservedBytes`，`peakBytes` 记录历史峰值。以上只反映声明的资源权重。实测绘制缓冲可用 [renderer.residency()](../three/README.md)。
- 加载和挂载错误保存在 `stats.failures`。用 `grid.retry(key)` 重试当前格。清理出错时仍尝试释放其他资源，检查 `cleanupErrors` 与 `lastCleanupError`。`await grid.settled()` 等待所有请求结束，包括未返回的取消项。预算不足或失败的格子不会阻止 Promise 完成。只在预加载边界或测试时等待，不要阻塞固定模拟步。
- `grid.dispose()` 取消所有请求并立即卸载可见格子。被取消的工作完成后仍会回收其结果。局内存档保存模拟状态和观察点，恢复时重新计算视图和预算。相机切换、等待和加载失败不改变路权或库存。

[双宿主专项](../../tools/three/reference/partition-stream.mjs) 用本地异步几何加载、两次迟到和连续 20 次预算收紧与跨区跳转，核对真实的几何缓冲与释放计数。此项不测试网络、远程存储和后台解码吞吐。

```sh
node --unhandled-rejections=strict --test packages/engine/partition*.test.mjs packages/engine/stream.test.mjs
node tools/three/reference/partition-stream.mjs target/r53/partition-stream.json
```
