# Alpha-1 · Rust 常驻场景与玩法查询

角色移动后，手上的物品在哪里？父节点隐藏后，子节点是否仍可见？[SceneState](../src/scene_state.rs) 保留局部变换、父子关系和世界变换，允许游戏在没有窗口、渲染器和物理步的情况下查询这些值。

## 游戏入口

TypeScript 在同一批 Three 对象上使用 [Game](../packages/engine/index.js)。需要同时算多个挂点时，使用一次 `worldPositions` 可以共享一次查询。

```ts
const [handPosition, itemPosition] = game.worldPositions([hand, item]);
const reachable = handPosition.distanceTo(itemPosition) <= 1.5;
```

Rust 游戏直接调用带类型的接口。下例在 tick 0 把物品挂在角色右侧 1 个单位，随后只更新角色。游戏也可以提交骨骼挂点已经算好的局部矩阵。

```rust
use tide3d::{Mat4, Vec3, scene_state::{Edit, Node, SceneState}};

let mut scene = SceneState::default();
let player = Node { id: 1, parent: None, local: Mat4::IDENTITY, visible: true };
let item = Node { id: 2, parent: Some(1), local: Mat4::from_translation(Vec3::X), ..player };
scene.sync(0, &[Edit::Upsert(player), Edit::Upsert(item)]).unwrap();

let moved = Node { local: Mat4::from_translation(Vec3::X * 3.), ..player };
scene.sync(12, &[Edit::Upsert(moved)]).unwrap();
let pose = scene.get(2).unwrap();
assert_eq!(pose.world.transform_point3(Vec3::ZERO), Vec3::X * 4.);
assert!(pose.world_visible);
```

## 所有权与提交边界

- 遵循 [RFC v1 的状态规则](architecture-rfc-v1.zh-CN.md)。普通对象由脚本或 Rust 玩法逻辑写局部矩阵。动态刚体的位置来自[固定步模拟](simulation-protocol.md)，SDK 先按当前父变换恢复局部位置，再发起查询。场景查询不回写物理，不推进模拟。
- `game.worldPosition`、`game.worldPositions` 和 `game.snapshot` 建立显式查询边界。允许在初始物理步之前查询，允许同 tick 多次或跨若干 tick 查询，禁止时间倒退。空增量也更新查询 tick。场景 ID 仅在当前场景中标识同一对象，和物理槽位、资源句柄彼此独立。
- 一批内同一 ID 取最后一次编辑。父节点可晚于子节点提交。换父时提交新父 ID 和换父后的局部矩阵。删除采用显式逐个移除，或同批把保留的子节点挂到其他父节点。不存在的 ID 可重复删除。
- Rust 从旧的父子索引找到受影响子树，迭代解析父链，利用未变祖先的缓存。世界矩阵等于父世界矩阵乘局部矩阵。可见性等于本节点与所有祖先可见性之交，仅表示场景层级状态。相机层、视锥和遮挡另行判断。

## v1 传输格式

QuickJS 和 Wasm 在同一个 `Simulation` 实例上提供两项方法，场景和物理独立计时。所有矩阵均为 16 个列优先的 Float32。正整数 ID 上限 16,777,215，tick 范围 0 至 16,777,215。

| 方法 | Float32Array 头部 | 行 |
| --- | --- | --- |
| `syncScene(batch)` | `[1, tick]` | 每行 20 项。写入为 `[1, id, parent, visible, ...local]`。根节点 parent 填 0，visible 为 0 或 1。删除为 `[2, id]` 后跟 18 个零 |
| `sceneSnapshot()` | `[1, tick, count]` | 每行 19 项 `[id, parent, worldVisible, ...world]`。返回全部节点，包括隐藏节点，按 ID 升序 |

输入格式、ID、tick、非有限矩阵、缺失父节点和环分别返回 `TIDE_SCENE_BATCH`、`TIDE_SCENE_ID`、`TIDE_SCENE_TICK`、`TIDE_SCENE_MATRIX`、`TIDE_SCENE_PARENT`、`TIDE_SCENE_CYCLE`。Rust 返回 `Error`，JS 宿主抛出带错误码的异常。拒绝后原树和 tick 都保持不变，允许修正重试。

**成本与范围**　空增量为 8 字节，每次写入或删除增加 80 字节。当前 SDK 仍遍历全部场景节点以发现变更，并从 Rust 回读 12 + 76 × 节点数个字节。纯 Rust 的 `get(id)` 可直接读取一个缓存节点。渲染桥仍独立处理绘制、几何和材质。此协议不承担资源释放、蒙皮求解或相机剔除。

## 回归

```sh
cargo test -p tide3d --lib scene_state
cargo test -p tide3d --doc scene_state
cargo test -p tide3d-js --lib simulation::
```

覆盖父链变换与可见性、换父和移除、环及孤儿整批回滚、浮点溢出、空增量和与物理独立的 QuickJS 查询。
