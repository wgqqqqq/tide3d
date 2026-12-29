# 四向寻路与动态障碍

`NavGrid` 用 Rust A* 求整数格上的最短路径。格坐标为 `[x, z]`，从 `[0, 0]` 开始。每格可向四个相邻格移动，代价均为 1。整张地图最多 1,048,576 格。网格与场景的对应关系由作者指定。

## 打开闸门后让信使通过

假设关卡里已有受脚本驱动的 `courier` 和闸门的碰撞代理 `door`。它们与网格都使用关卡局部坐标。`level.barrier` 适合需要同时更新物理和导航的对象。

```ts
import { GridNavigator, NavGrid } from '@tide3d/engine';

const grid = level.own(new NavGrid(5, 1));
courier.position.set(0, 0, 0);
door.position.set(2, 1, 0);
level.add(courier, door);
const gate = level.barrier(door, { size: [1, 2, 1], grid, cells: [[2, 0]] });
const runner = new GridNavigator(courier, grid, { speed: 2 }).moveTo(4, 0);
level.onTick(({ delta }) => { runner.update(delta); });
level.onInput('interact', () => {
  gate.setEnabled(!gate.enabled);
  door.visible = gate.enabled;
});
```

闸门关闭时 `runner.status` 为 `blocked`。打开后，网格立即放行，`runner.update` 在下一次调用时重算路线，物理在下一次固定步提交时更新。若门带开启动画，应等通道完全清空再放行。游戏决定何时允许关门，避免把角色封在障碍格中。

`GridNavigator` 的 `origin` 为零号格中心在物体父坐标系中的 XZ 坐标，默认 `[0, 0]`。`cellSize` 默认为 1，`moveTo(x, z)` 使用局部坐标，四舍五入到最近格心。路径中途改变时，角色先回到上一个到达的格心再转向。角色半径、动态刚体和群体避让不由这个控制器处理。避免给同一物体再挂一个运动控制器。

## 多个物件占用同一格

只需要导航阻挡时，用 `grid.obstacle`。例如两个临时施工区在同一条小路上重叠。

```ts
const road = level.own(new NavGrid(8, 3));
const west = level.own(road.obstacle([[2, 1], [3, 1]]));
const east = level.own(road.obstacle([[3, 1], [4, 1]], false));
east.setEnabled(true);
west.dispose();
road.isBlocked(3, 1); // true，东区仍在施工
east.setEnabled(false);
road.isBlocked(3, 1); // false，通行
```

- 构造时复制非空格子列表并去重，默认启用。整批校验后才修改网格。移动障碍时释放旧句柄，再按新位置创建。
- `setEnabled(false)` 暂时撤销占用。`dispose()` 永久释放，可重复调用。释放或网格销毁后，句柄的 `enabled` 为 `false`，再次切换会报错。
- `grid.setBlocked(x, z, blocked)` 与 `setBlockedCells(cells, blocked)` 修改手工指定的地形。地形或任一启用的物件均能阻挡。障碍覆盖期间修改地形，最后一个障碍撤销时会露出最新地形。
- `grid.revision` 每批实际改变通行性时加一，重复占用和同值写入不触发重规划。JS 仅跟踪被占用格的计数与下层地形，首次覆盖时逐格查询地形，变更按批提交给 Rust，不遍历整张图。
- [建造区](BUILDING.md) 配置 `navigation` 后自动为实体建筑分配格子。避免再手动重复绑定。网格句柄不进存档，重新进入关卡时从地形与游戏状态重建。

## 靠近一个被阻挡的目标

`grid.path(from, to)` 返回含两端的格坐标数组。起点或终点被占用、路线不通时返回 `null`。攻击占一格的据点时，可以保留据点的阻挡，寻找可达的相邻站位。

```ts
const path = grid.pathToAdjacent([0, 0], [2, 0]);
if (path) {
  const [x, z] = path[path.length - 1];
  runner.moveTo(x, z); // 零原点，单位格
}
```

`pathToAdjacent` 最多发起四次 Rust A* 搜索，选最短的可达路径。等长时依次优先 +X、+Z、−X、−Z。若已在可行走的邻格，路径仅含起点。不存在可达邻格时返回 `null`。按目标变化、当前站位需要重新选择或网格版本变化来调用。多格建筑的交互点及武器射程由游戏选择。若攻击仍需视线验证，请另做[物理查询](PHYSICS.md)。

在仓库根目录执行 `node --test packages/engine/navigation.test.mjs packages/engine/barrier.test.mjs`。需先构建 `target/tide3d-three`，测试直接调用 Wasm 版 Rust 导航。
