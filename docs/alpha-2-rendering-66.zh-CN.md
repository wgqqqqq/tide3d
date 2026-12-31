# Alpha-2 第 66 轮 · Rust 响应式场景与执行等价性

[基线 R65](https://github.com/wgqqqqq/tide3d/commit/99fe4f41f98cd5117e052a0c7ace612553012dd6) · [四组实测](rendering-66/summary.json) · [星环熔炉回归](rendering-66/orbit.json) · [最后一车灯油回归](rendering-66/oil.json)

**23 个属性可以交给 Rust 增量执行，两个宿主上的游戏结果和同端采样画面均保持一致。现有数据还不能证明整帧稳定提速。** 常规包 D 相对 A 在 Metal 快 4.3%，WebGPU 慢 0.08%，但两端诊断包方向均为负，四次运行范围也有重叠。保留普通 TS 入口，开发者可以显式选择 `SceneBehavior`。

## 从主相机瓶颈到四条改动

[R65](alpha-2-rendering-65.zh-CN.md) 的主相机准备在减少实例检查后仍变慢。这里分别核查哪些计算能跳过、哪些值必须发布，以及省下的工作是否足以抵消跨语言同步。参考下列本地源码，未把其他框架的运行数据作为 Tide3D 的性能证据。

| 源码位置 | 采用的机制与失效条件 |
| --- | --- |
| NSH `7bfe3d5`，`crates/nsh-bundler/src/jsx.rs` 15–40、1199–1215，`crates/nsh-core/src/reactive.rs` 859–952、1319–1395 | 区分静态结构与动态依赖。图只构建一次，输入按位相同就跳过，计算结果不变则停止向下游传播。 |
| NSH 同版，`crates/nsh-core/src/animation/graph.rs` 1243–1299、2506–2521 及 `animator.rs` 146–161、548–579 | 只将变化的输出送到受影响对象。Tide3D 由游戏显式推进时间，倒放、暂停、重开无须额外的宿主时钟。 |
| Bevy 0.18.1，`crates/bevy_transform/src/systems.rs` 109–154、364–393 | 按依赖传播父节点变化，区分“需要求值”和“世界变换确实改变”。父子位移抵消时保留子节点的世界版本。 |
| three.js r188，`src/core/Object3D.js` 1160–1233 | 手动矩阵、自动更新与公开数组均可观察。仅在私有存储且版本仍有效时使用差量写入。 |

**响应式场景。** [变换树](../src/transform_tree.rs) 可返回局部和世界矩阵各 16 位的元素变更掩码。[QuickJS 同步](../packages/native-js/src/tree/frame.rs) 分开统计候选检查、实际读取和写入。外部暴露或替换数组、发布被跳过或失败、重入改变版本时重新验证或完整同步。[6,510 节点探针](rendering-66/tree.json) 中移动 148 个节点，检查 4,736 项，实际读取 0 项、写入 592 项。公开数组用例仍读取 16 项。此项收益仅适用于原生桥。

**原生行为。** [Rust 核心](../crates/tide3d-core/src/behavior.rs) 独立于 JS 和渲染器。复用批量变换的标量运算，持久保存静态依赖图、反向边与输出。按拓扑顺序求值，非有限结果回滚。12,294 节点、4,100 输出的测试中，改一个独立输入只求值 3 个节点并发布 1 个输出，重复输入时求值 0 个。QuickJS 和 Wasm 都通过一次更新返回变化索引和值。

```ts
import { SceneBehavior } from '@tide3d/three';

const motion = new SceneBehavior(({ time, input, bind }) => {
  bind(mesh.position, 'y', time.mul(2).sin().add(input('base')));
});

motion.update(seconds, { base: 1 });
motion.dispose();
```

[SDK](../packages/three/scene-behavior.js) 通过普通属性写入保持 Euler 和四元数联动。关卡可用 `level.own(motion)` 自动释放。遵守 RFC v1 单写入方约定，位置绑定和引擎已有位置所有者互斥。手工赋值、旋转别名仍需作者避免冲突。自定义 setter 抛错会释放图，已写入的 JS 属性无法原子回滚。缺少宿主支持时报告 `TIDE_MISSING_SCENE_BEHAVIOR`。

**持久渲染。** [Render World](../src/render_world/frame.rs) 在绑定布局中按世界版本复用包围球和绕向，每个候选增加 32 B。相机或阴影视图变化仍重新测试可见性，未绑定的可变局部边界重新计算。64 个对象的移动相机测试仍检查 64 个包围球，球变换从 64 降到 0，行列式计算从 63 降到 0。隐藏期间镜像后重新出现会重算。父子反向位移时 64 个子实例都保持原值。

**TS 与 Rust 等价。** [游戏入口](../examples/orbit-foundry/game.ts) 共用同一套规则和场景，只注入[普通运动函数](../examples/orbit-foundry/motion.ts)或[声明式数值绑定](../examples/orbit-foundry/graph-motion.ts)。[独立属性测试](../tools/three/reference/orbit-motion.test.mjs) 比较 1,818 个状态的 41,814 个值，最大绝对误差 1.78 × 10⁻¹⁵。引擎中没有对象名、资产名或关卡分支。

## 《星环熔炉》四组同负载对照

Apple M4，macOS QuickJS + Metal 离屏、Chromium 159.0.8154.113 无头 WebGPU。640 × 400，4× MSAA、Bloom、每帧 5 次渲染，最多 3 帧在途。种子 42，`repair.json` 共 482 步，每步一帧。每端诊断顺序为 ABDC、BCAD、CDBA、DACB，常规包为 ADDA、ADDA。CPU 列取每次排除前 30 帧后的均值，再取四次中位数。FPS 取四次完整吞吐中位数，含第一帧和队列排空，排除宿主初始化、录制与截图。无垂直同步，数值不能外推到窗口或手机。

| 组别 | 执行内容 | Metal CPU ms | Metal FPS | WebGPU CPU ms | WebGPU FPS |
| --- | --- | ---: | ---: | ---: | ---: |
| A | 实时输入、TS 游戏与表现、正常渲染 | 1.0499 | 862.9 | 0.3312 | 916.2 |
| B | 应用预录表现变化、正常渲染 | 0.9905 | 917.7 | 0.2998 | 918.3 |
| C | Rust 回放预录绘制命令 | 0.1759 | 1,142.3 | 0.0750 | 1,083.3 |
| D | 实时输入、TS 游戏、Rust 行为图、正常渲染 | 1.0675 | 851.1 | 0.3487 | 892.9 |

[Metal 诊断](rendering-66/macos-bloom-abcd.json) · [WebGPU 诊断](rendering-66/web-bloom-abcd.json)。只有 A、D 实际运行玩法。B、C 用于定位成本，B 到 C 同时跳过了场景同步及渲染准备，不能将差值全部算作 JS 开销。D 保留碰撞、计分、可见性、粒子调度和 HUD 等 TS 逻辑。

| 去掉绘制录制功能的常规包 | CPU ms | CPU P95 ms | 游戏步 ms | 渲染侧 CPU ms | FPS | 四次 FPS 范围 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Metal A](rendering-66/macos-bloom-ad.json) | 1.0989 | 1.4735 | 0.10695 | 0.9171 | 829.1 | 802.5–893.3 |
| Metal D | 1.0467 | 1.2450 | 0.10955 | 0.8672 | 864.4 | 830.6–888.2 |
| [WebGPU A](rendering-66/web-bloom-ad.json) | 0.3260 | 0.6000 | 0.03555 | 0.2892 | 901.3 | 793.7–919.1 |
| WebGPU D | 0.3421 | 0.6000 | 0.03985 | 0.3030 | 900.6 | 871.6–921.4 |

含初始化的 483 次图更新共求值 22,674 次，发布 8,491 项，逐次全写会是 11,109 项。12 次没有变化。**两端游戏步仍多花了 2.6 和 4.3 微秒。** 目前结果要回写公开 JS 属性，再进入通用渲染同步。Metal 主相机 A、D 同为 487,728 次矩阵检查、29,984 次元素读取、147,930 次写入和 13,424 次批次准备。单次主相机矩阵计时由 [R65](rendering-66/r65-camera.json) 的 0.0574 降至 0.0436 ms，只作定位。下一步优先实测在没有 JS 读者时直接把连续输出交给 Rust 场景，并为显式读取、所有权移交和重开补等价断言。

### 逻辑、画面和宿主

- A、D 逐步游戏摘要一致，2,381 个初始通道和 7,295 个变化通过校验，最大误差 Metal 为 0、Web 为 4.44 × 10⁻¹⁶。四组 draw 和三角形序列一致。同一宿主的 9 个采样帧和末帧 PNG 哈希逐组吻合。
- 普通入口的 replay、repair、timeout 分别执行 392、482、1,811 步。双端末帧比较中 repair 有一个像素相差一个色阶，其余两条相同。
- 《最后一车灯油》直达、绕路、封路、失败、再通航均通过。直达第 4,855 步到货，绕路第 8,508 步，再通航第 8,611 步到货、第 9,450 步点亮。再通航双端各跑 10,800 帧，含千实体模拟、跨宿主交替恢复与重开。18 份存档哈希与 R65 一致，最大位置差 3.55 × 10⁻¹⁵。归档保留结果、存档和图像摘要，长测只保留关键状态。
- 两端均使用真实 GPU 无头运行。窗口交互、手机和功耗未测。

| Metal D | WebGPU D |
| --- | --- |
| ![Metal 离屏末帧](rendering-66/macos.png) | ![WebGPU 无头末帧](rendering-66/web.png) |

## 验证与复跑

Rust 工作区库测试 494 通过，另行运行 17 个忽略项均通过。核心文档测试 7 通过。格式和相关包严格 Clippy 通过。严格 JS 测试 851 通过，3 个外部游戏实测缺少环境而跳过。SDK 用例 45 个及 Alpha-1 验证通过。

```bash
export THREE_DIR="$HOME/workspace/three.js"
out=target/r66-repro
for host in macos web; do
  node tools/three/reference/execution-abc.mjs "$out/compare" "$host" bloom --abcd
  node tools/three/reference/execution-abc.mjs "$out/compare" "$host" bloom --ad
done
node tools/three/reference/execution-report.mjs "$out/compare" >"$out/compare/summary.json"
node tools/three/reference/orbit-replay.mjs "$out/orbit"
node tools/three/reference/oil-replay.mjs "$out/oil" 3
cargo test --locked --workspace --lib
cargo test --locked --workspace --lib -- --ignored
node tools/three/sdk-usage.mjs
cargo tide verify alpha-1
```
