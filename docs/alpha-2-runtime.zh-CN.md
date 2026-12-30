# Alpha-2 第三十六轮 · 按需装配与统一运行时

[研发计划](engine-plan.zh-CN.md) · [SDK 入口](../packages/engine/README.md) · [固定步](../packages/engine/SCHEDULER.md) · [实测数据](runtime/verification.json)

本轮以 `0a45595` 为基线，迁移现有调用方，移除默认装配。未新增游戏玩法。开发者继续使用同一个 three.js 场景、相机和对象。

## 迁移入口

```ts
import { Scene, PerspectiveCamera, Mesh, BoxGeometry } from '@tide3d/three';
import { Game, physics } from '@tide3d/engine';

const scene = new Scene();
const camera = new PerspectiveCamera();
camera.position.z = 5;
const cube = new Mesh(new BoxGeometry());
scene.add(cube);

const game = new Game({ scene, camera, systems: [physics], gravity: 0 });
const body = game.physics.attach(cube, { type: 'dynamic' });
game.onTick(() => body.move(game.input.axis()[0], 0));
game.start();
```

- 只要固定步、输入、快照、JSON 进度或普通绘制，就用 `new Game({ scene, camera })`。未装物理时，常规步进和绘制不会创建 Rust 模拟实例。首次请求 `snapshot()`、`worldPosition()` 或 `worldPositions()` 仍需宿主提供 Rust 场景查询。
- 按需导入 `levels`、`physics`、`models`、`hud`、`ui`、`audio`。关卡管理器由 `levels` 创建。TS 从构造参数推断能力，辅助函数可写 `Game<'ui'>` 或 `Level<'physics'>`。`Level` 和 `Levels` 仅作类型使用。JS 访问未选服务会收到 `TIDE_MISSING_SYSTEM`，`panelInput` 需要 `ui`。动态关卡文件中的碰撞体在载入时检查。
- 使用 `game.input.set` 与 `game.input.drag` 排入输入，读取用 `held`、`pressed`、`axis`、`look`。宿主和模拟器内部的消费、队列、时间累加器不对应用开放。
- `game.stop()` 暂停窗口循环，手动步进仍可用。需要保存时先调用 `game.save()`，最终退出调用 `game.dispose()`。外部传入的渲染器仍由应用释放。

## 四条边界

| 责任 | 执行方式 | 约束 |
| --- | --- | --- |
| [Game](../packages/engine/game.js) | 主入口导出可静态裁剪的系统工厂。游戏宿主将模型解析模块直接绑定到固定版本的 GLTFLoader | 仅选择模型时才随系统带入解码器。显式导入加载器也可独立使用。构造失败、窗口启动失败都清理已建立的绑定 |
| [身份](../packages/engine/identity.js) | `game.id(node)`、场景快照、物理体及事件共享同一个游戏内数字。`game.find(id)` 只查当前关卡注册表，`game.physics.get(id)` 只查物理体 | 对象换父或重挂时 ID 不变。字符串别名归关卡。槽位可复用，旧句柄失效。跨游戏和存档请使用业务键 |
| [资源](../packages/three/README.md#resource-lifetime) | 关卡和组件按作用域释放，资源等最后租约结束。几何、实例、材质、纹理和渲染器销毁时通知对应渲染批次。原生已提交帧编码后再回收 | 旧代回调不能清除新绑定。共享资源仍可使用。移出场景不等于转移所有权。QuickJS 每个场景同时允许一个 GPU 视图。设备管线可复用，未验证物理显存归还时点 |
| [调度](../packages/engine/scheduler.js) | 统一 60 Hz 固定步，单次最多补六步。输入、逻辑、提交与事件、模型动画、`afterPhysics`、镜头、`afterStep` 依次运行 | 启动时只提交一次第 0 步。移除订阅即时生效。提交前异常停止调度，提交后异常保留已提交步号。渲染和观察不推进时间 |

Rust 侧通过 [World 对象绑定](world.md)显式关联实体与场景节点。`ObjectId::Native` 使用原生节点句柄，`ObjectId::Runtime` 使用对应游戏内的正 24 位数字。销毁实体时清理双向索引。绑定按世界隔离，SDK 不会自动为每个网格创建 ECS 实体。

切换关卡时先暂存旧状态，再构建并挂载候选关卡。挂载失败时释放候选，保留旧关卡、订阅和存档来源。挂载成功后再发布新关卡并释放旧关卡。应用监听器造成的任意外部副作用由应用负责。

## 产物与回归

[生产包测试](../tools/three/native/game.test.mjs)沿用上一轮的裸 `Game` 导出探针。相同脚本的压缩 JS 从 468,806 B 降至 303,988 B，减少 35.2%。统计包含 three 核心与宿主 JS，不含 Wasm、原生二进制和模型资源。六个单系统构造探针另外检查实际进入产物的模块。这里没有测量帧率、启动时间或显存收益。

- 42 个 TypeScript 样例入口及[系统选择正反例](../tools/three/game-systems.types.ts)通过严格检查。441 项 JS 测试、309 项 Rust 库测试通过，含真实 GPU 离屏资源回收测试。另跑预制体、原生窗口叠层、Alpha-1 验收和发布包清单检查。
- 12 个现有样例在 Chrome WebGPU 与 Apple M4 上的 QuickJS / Metal 窗口每端各有 184 个检查点。自动化输入由验证包注入，业务入口共用。按玩法事件对齐，检查状态和出图。分辨率、字体与截图时刻可能不同，未要求逐像素相等。
- 《极夜温室》v1 旧入口单独跑 Web 与 Metal 的剧情验证，每端 14 项断言，覆盖存取进度、胜负与重开。此项独立计数。

| 样例 | 每端窗口检查点 | 验证重点 |
| --- | ---: | --- |
| 天穹突袭 | 21 | 锁定、闪避、平台和首领战。逐点比较生命、受击、击杀、掉落、护盾、结局与首领状态 |
| 风灯群岛 · 救援 | 70 | 每端四次启动，核验任务、同伴、装备和跨进程恢复 |
| 夜港 · 暴雨断航、赤峡 · 沙暴前哨 | 11 + 11 | 重启前后逐点对照模拟状态 |
| 角色分层与挂点、飞行员操作台 | 10 + 8 | 动画分层、重复播放、骨骼与挂点 |
| 场景加载与卸载、日落双港、松岛营地 | 6 + 7 + 12 | 失败重试、异步竞态、卸载、建造和恢复 |
| 通行与镜头、冲量试验台、双桥邮差 | 8 + 9 + 11 | 镜头遮挡、冲量、碰撞层、障碍和切关 |

《风灯群岛》的过桥检查点暴露了一个实际时序问题。初次截图里两端的玩家都已到达 x 约为 8 的边界，地名却分别显示风灯港和向阳磨坊。原先在 `onTick` 内调用的呈现函数读到了积分前的位置。将同一函数移到 `level.afterStep`，用已提交的位置更新地名和相机，并在两端的 `alongside` 检查点断言相机横坐标等于玩家横坐标。

中继电池单列 WebGPU 与 Metal 离屏对照。林火守夜单列原生无窗口逻辑，100 轮建造拆除后检查孤立对象、建筑和记录。未运行移动端。

## 复现

在仓库根目录完成 [Alpha-1 环境准备](alpha-1.zh-CN.md)，窗口脚本按顺序执行。测试工具会打印结果目录。

```sh
cargo build --locked --release -p tide3d-js --bins
cargo tide verify alpha-1
cargo test --locked -p tide3d -p tide3d-world -p tide3d-three -p tide3d-js --lib -- --include-ignored --test-threads=1
node tools/three/sdk-usage.mjs
node --unhandled-rejections=strict --test --test-concurrency=4 packages/engine/*.test.mjs packages/engine/test.mjs packages/three/*.test.mjs tools/three/native/game.test.mjs tools/three/reference/{trade,logistics,settlement,vault,traffic,freighters}.test.mjs examples/nightport/operations.test.mjs examples/relay-battery/relay.test.mjs tools/three/native/{model-loader,check-save}.test.mjs
TIDE_PREFAB_GPU=1 node --test packages/engine/prefabs.test.mjs
TIDE_OVERLAY_GPU=1 node --test tools/three/native/overlay.test.mjs
r=tools/three/reference
node "$r/polar/run.mjs" web,metal v1 story
for sample in motion rigging stream scene frontier clearance rigid barrier; do
  node "$r/$sample-lab.mjs"
done
node "$r/skybreak.mjs"
node "$r/beacon.mjs" all rescue
node "$r/settlement/run.mjs" outpost 100 both hire
node "$r/settlement/run.mjs" nightport-storm 100 both hire
node "$r/relay-battery.mjs"
node "$r/emberwatch-lifetime.mjs"
```
