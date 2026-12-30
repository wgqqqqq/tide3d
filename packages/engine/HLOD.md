# 静态远景代理

`StaticCluster` 把一组静态物件按近景或远景一次性挂入场景。可以单独使用，也可让 [WorldPartition](WORLD-PARTITION.md) 决定每个格子的精度。相机和模拟不归它管理。

```ts
import { StaticCluster, type Level, type PartitionCell } from '@tide3d/engine';
import { BoxGeometry, Mesh, MeshStandardMaterial } from '@tide3d/three';

// 在 mount(cell) 内返回 makeBlock(level, cell, paint)。共享的 paint 由关卡持有。
function makeBlock(
  level: Level,
  cell: PartitionCell<{ x: number, z: number }>,
  paint: MeshStandardMaterial,
) {
  const cluster = new StaticCluster(level.root, { minSize: 0.35 });
  try {
    const shape = cluster.own(new BoxGeometry(2, 3, 2));
    for (const { x, z } of cell.items) {
      const wall = new Mesh(shape, paint);
      wall.position.set(x, 1.5, z);
      cluster.add(wall);
    }
    return cluster.build(cell.detail);
  } catch (error) {
    cluster.dispose();
    throw error;
  }
}
```

- 坐标相对构造时传入的父节点。加入未挂载、无子节点的普通静态 `Mesh`，在 `build` 之前完成变换。使用默认图层、非退化的三维几何体和单一不透明纯色 Basic 或 Standard 材质。不支持贴图、透明、顶点着色、蒙皮、形变或自定义程序。交互物、灯光和动态实体单独管理。
- `build('near')` 保留原几何和材质，由 `StaticScatter` 合批。`build('far')` 取局部包围盒和颜色，Rust 按变换后的三个边长中的中间值筛选，低于 `minSize` 的部分舍去。默认阈值为零，全部被筛去时保留最大的一件。每格只持有一份 12 三角形的盒体，每件对应一个有颜色的实例，合为一个 InstancedMesh。保留局部朝向和基础色，轮廓、受光、阴影和材质细节会变化。原物件很简单时三角形数未必减少。代理只合并表现，按格确定阴影开关，无法用来替代精确碰撞或拾取。
- 一个实例只能构建一次。只把独占资源交给 `own` 一次。近景随单元卸载释放，远景构建完立即释放输入资源，卸载时释放新代理。借用的模板始终由外层管理。`dispose()` 可以重复调用。若格子没有任何物件，直接返回一个空的可释放对象。
- `snapshot()` 返回存活实例的 `parts`、`detail`、`sourceTriangles`、`triangles`、`drawables`。输入几何和输出几何数量按该次构建计算，实际绘制次数还受合批、阴影和裁剪影响。
- Rust 可直接调用 `tide3d::geometry::cluster_proxy(&rows, min_size)`。每行 15 个 f32，依次为中心点、三个有向半轴、线性 RGB。返回 N 个列主序 4×4 矩阵，紧接 N 组线性 RGB，N 为保留件数。矩阵用于边长 2、中心位于原点的立方体。对称盒体的镜像轴在 Rust 中翻转，保持绕序一致。构建在切换时同步执行，大型资产应提前分组。

### 近景固色批次

`new StaticCluster(level.root, { bakeColors: true })` 与 `new StaticScatter(level.root, { bakeColors: true })` 在 Tide3D 宿主下启用相同的近景路径，默认关闭。只提交已定稿的装饰网格。网格需在同一空间格内共享几何、阴影、图层、裁剪及排序状态。材质限定普通、不透明、无纹理的 Basic 或 Standard，除色调外渲染参数一致。自发光、顶点色、HDR、不能精确还原到 sRGB8 的线性色和带枢轴的物件留在原有路径。

SDK 按绘制状态分组，Rust 一次编译本地矩阵和线性 RGB，不保留输入引用。合批后每个实例使用自己的色调，批次共享白色材质副本。修改原材质不影响副本。释放时仅清理生成的批次及材质副本，显式 `own` 的输入仍按原规则回收。合并可能改变等深共面三角形的绘制次序，有顺序要求的对象应单独管理。
