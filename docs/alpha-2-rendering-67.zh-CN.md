# Alpha-2 第 67 轮 · Rust 行为图直接驱动 Render World

[基线 R66](https://github.com/wgqqqqq/tide3d/commit/afcc2343da4f44643bb28852296de77fde7487b1) · [实测汇总](rendering-67/summary.json) · [读取来源](rendering-67/pose-reads.json) · [场景树](rendering-67/tree.json) · [星环熔炉](rendering-67/orbit.json) · [最后一车灯油](rendering-67/oil.json)

**原生渲染已能直接使用 Rust 位姿。** 《星环熔炉》8 个对象的 22 个变换分量共变化 8,399 次，482 次渲染没有读回任何局部位姿。保持同一张行为图，取消这些输出的脚本回写后，游戏步 CPU 时间从 109.10 降至 96.45 微秒。对比普通 TS，常规包的整帧吞吐在 Metal 低 1.0%，WebGPU 低 2.3%。当前仍建议保留普通 TS 入口，按需选用行为图。

## 开发入口与所有权

```ts
import { SceneBehavior } from '@tide3d/three';

const motion = new SceneBehavior(({ time, input, transform, bind }) => {
  transform(mesh, {
    position: { y: time.sin().add(input('base')) },
    rotation: { y: time.mul(0.5) },
  });
  bind(light, 'intensity', time.cos().add(2));
});

motion.update(seconds, { base: 3 });
const height = mesh.position.y;
motion.dispose();
```

同一份 TS 在两端运行。新入口 `transform` 从绑定到销毁独占整个局部变换，包括省略的分量。需要分轴交给不同写入方时用原来的 `bind`。游戏仍提供绝对时间和输入，暂停、跳步、回退、重开都沿用同一套规则。关卡可用 `level.own(motion)` 管理生命期。详见 [SDK](../packages/three/README.md) 和[游戏中的绑定](../examples/orbit-foundry/graph-motion.ts)。

- **QuickJS + Metal** 使用 [Rust 位姿表](../packages/three/src/behavior/poses.rs) 作为受托局部变换的唯一写入方。图创建时一次登记基础位姿与输出索引。每次成功求值只向 JS 返回计数和未托管的变化。普通属性、灯光仍走原有发布路径。
- [原生场景树](../packages/native-js/src/tree/scan.rs) 在初次捕获和增量帧中合并脚本脏槽位与位姿句柄，使用当前父节点计算世界矩阵。[Render World](../packages/native-js/src/tree/render.rs) 继续处理版本、剔除和批次。各场景树自行比较上一次的值，第二个视图不会丢失第一个视图已经消费的变化。每次仍需检查已绑定对象，工作量与绑定数量相关。
- [JS 视图](../packages/three/scene-behavior-poses.js) 保留原三维向量、Euler 和四元数的对象身份。读取时按对象拉取一个快照，同一图版本内可复用。受托位姿变化后才失效。释放时把最新值交还原对象，旧句柄失效。线程内弱引用索引不持有场景或 JS 对象。数字 ID 单调分配，耗尽时拒绝新绑定。
- [渲染快照](../packages/three/scene.js) 不对含原生位姿的帧启用跳过变换求值的静态回放。绑定、解绑、换父、切换渲染器都会重建相关订阅。公开矩阵 setter 在捕获中途改变绑定时，[同步层](../packages/three/tree.js) 放弃该次槽位缓存。
- **WebGPU** 的场景遍历仍由 JS 执行。Wasm 计算行为图，使用普通属性发布。QuickJS 的非 XYZ 旋转、手动矩阵和不受支持的布局也会回退。直连要求标准 Euler 与四元数回调。显式读取、世界矩阵发布、可见性与材质数据仍有成本。本轮没有引入第二套 TS 对象或让 Rust 核心依赖宿主。

## 从成熟实现借鉴了什么

R66 的 D 组在两端都多花了游戏步时间，原生主相机与 A 有完全相同的矩阵读写量。沿着每帧必经的数据路径追查，原因之一是图的结果先回到 JS 属性，再由原生树读取。

| 本地源码 | 对本轮的影响 |
| --- | --- |
| NSH `7bfe3d5` 的 `crates/nsh-core/src/animation/graph.rs` 1243–1299，`animator.rs` 146–161、188–225、548–579 | 图持有连续状态，经绑定表送到挂载对象。销毁必须清理索引。Tide3D 允许多个场景树独立消费同一张图，因此每棵树保留自身对照值。 |
| 同版 `crates/nsh-platform-macos/src/animation.rs` 65–100 | 原生视图根据新旧值决定更新范围。局部位姿变化不要求重新提交对象、材质或网格。 |
| Bevy 0.18.1 的 `crates/bevy_transform/src/systems.rs` 109–154、364–393 | 区分本地变化与父层级传播。换父时仍要更新依赖关系。 |
| three.js r188 的 `src/core/Object3D.js` 137–217、1160–1233 及 `src/math/Quaternion.js` 301–325 | 保留既有对象身份和显式查询行为，原生合成遵循 XYZ 欧拉角的运算顺序。 |

## 《星环熔炉》无头实测

Apple M4，同一份构建，macOS QuickJS + Metal 离屏，Chromium 159.0.8154.113 无头 WebGPU。640 × 400、4× MSAA、Bloom、每帧 5 次渲染、最多 3 帧在途。种子 42，`repair.json` 482 步，每步一帧。每组四次。CPU 列先去掉每次前 30 帧再求均值，表中取四次中位数。吞吐取四次完整 482 帧的中位数，含第一帧和 GPU 队列排空，不计宿主初始化、预录和截图。数值仅适用于该无垂直同步离屏负载。

### 同一张图的原生对照

[独立对照 P/D](rendering-67/macos-bloom-poses.json) 使用同一常规包，顺序 PDDP、PDDP。P 仅在实验入口创建图时隐藏可选的位姿直连接口。两组都运行实际游戏逻辑和相同 Rust 表达式，使用相同 JS 读取点。

| 模式 | 游戏步 ms | 整帧 CPU ms | 离屏 FPS | 四次 FPS 范围 |
| --- | ---: | ---: | ---: | ---: |
| P · 全部回写 JS | 0.10910 | 1.0476 | 865.8 | 854.9–888.1 |
| D · 位姿直连 | 0.09645 | 1.0306 | 879.4 | 844.0–898.7 |

游戏步 CPU 降低 11.6%，整帧 CPU 降低 1.6%，吞吐提高 1.6%。单次详细探针中主相机矩阵阶段 0.0439 → 0.0391 ms，批次阶段 0.1774 → 0.1777 ms。整帧范围重叠，仍需更大独立工作负载验证。

| 桥接数据 | P | D |
| --- | ---: | ---: |
| 返回 JS 的变化分量 | 8,491 | 92 |
| 留在 Rust 的变化分量 | 0 | 8,399 |
| 更新返回包字节 | 147,448 | 16,928 |
| 脚本按需快照字节 | 0 | 49,712 |
| 两项合计字节 | 147,448 | 66,640 |

含初始状态共 483 次更新。表中按 Float64 协议计算有效载荷，v1/v2 包头各 3/4 个数，每项两个数，每份位姿快照 13 个数。两项合计减少 54.8%，不含建图、输入、析构、分配开销或其他渲染桥数据。脚本仍能读取受托值。[分阶段验证](../tools/three/reference/pose-reads.mjs) 记录初始检查读取 8 次，游戏步读取 470 次，包括尾迹位置复制，渲染读取 0 次。录制表现通道会额外读取所有对象，汇总 JSON 的 `behavior` 是录制核对，`live` 是无录制的详细帧，两者分开统计。

### A/B/C/D 诊断包

[Metal](rendering-67/macos-bloom-abcd.json) · [WebGPU](rendering-67/web-bloom-abcd.json)。顺序 ABDC、BCAD、CDBA、DACB。A、D 均有实时游戏逻辑，B、C 用于定位成本。

| 路径 | Metal CPU ms | Metal FPS | WebGPU CPU ms | WebGPU FPS |
| --- | ---: | ---: | ---: | ---: |
| A · TS 游戏与表现 | 1.0811 | 847.1 | 0.3422 | 875.9 |
| B · 表现变化回放 | 0.9780 | 916.8 | 0.3127 | 907.3 |
| C · Rust 绘制命令回放 | 0.1684 | 1,136.0 | 0.0769 | 1,117.8 |
| D · TS 游戏与 Rust 行为图 | 1.0377 | 872.9 | 0.3468 | 864.0 |

### 常规发布包 A/D

关闭绘制录制功能，顺序 ADDA、ADDA。与普通 TS 对照可见实际采用成本。

| 平台和路径 | 游戏步 ms | 渲染侧 CPU ms | 整帧 CPU ms | FPS | 四次 FPS 范围 |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Metal A](rendering-67/macos-bloom-ad.json) | 0.10535 | 0.8710 | 1.0467 | 860.1 | 845.1–889.2 |
| Metal D | 0.09840 | 0.8917 | 1.0627 | 851.6 | 806.2–895.0 |
| [WebGPU A](rendering-67/web-bloom-ad.json) | 0.03505 | 0.3011 | 0.3368 | 902.1 | 837.1–927.1 |
| WebGPU D | 0.04160 | 0.3056 | 0.3498 | 881.7 | 850.4–927.6 |

Metal 游戏步减少 6.6%，但本次渲染侧 CPU 时间增加 0.0207 ms，超过了游戏步节省的时间。Web 仍承担 Wasm 返回和 JS 赋值成本。Metal 主相机 A、D 的 29,984 次矩阵读取、147,930 次写入、13,424 次批次准备及 5,722,420 B 传输保持一致。下一步可先比较显式矩阵查询、非公开矩阵延迟发布和现有路径的成本，再决定是否扩展直连范围。

## 正确性与交付范围

- 真实 QuickJS 场景树探针驱动 128 个对象，连续两次模拟后只渲染一次，未触发 JS 位姿读回。保留引用读取、切换渲染器、换父、显式世界坐标查询、释放后脚本接管及捕获中途绑定均通过。独立 Rust 测试覆盖句柄过期、失败回滚、剔除和公开矩阵修复。
- 《星环熔炉》两端 482 步游戏摘要相同，A/D 的 2,381 个初始通道和 7,295 个表现变化通过比较，最大绝对误差分别为 1.11 × 10⁻¹⁶ 和 4.44 × 10⁻¹⁶。四组同端绘制及三角形序列、9 个采样帧与末帧 PNG 哈希一致，并与 R66 匹配。普通入口另跑通 392、482、1,811 步三条路线，跨端仅维修路线末帧一个像素相差一个色阶。
- 《最后一车灯油》直达、绕行、封路、失败和重新通航均通过。重新通航双端各 10,800 帧，第 8,611 步到货、第 9,450 步点灯。跨进程交替恢复和重开通过，最大位置差 3.55 × 10⁻¹⁵。18 份存档与 18 张末帧图像的哈希分别与 R66 一致。三帧在途的连续回放与串行结果相同。此处只作功能回归，未用于性能结论。
- Rust 工作区库测试 499 项通过，另行运行 17 项忽略测试全部通过。7 项核心文档测试、格式、相关包严格 Clippy、45 个 SDK 示例检查及 Alpha-1 验收通过。严格 JS 测试通过 857 项，3 项依赖外部游戏目录的实测跳过。
- 两端均为无窗口 GPU 验证。未测交互窗口、移动设备或功耗。

| Metal D 末帧，与 R66 文件逐字节相同 | WebGPU D 末帧，与 R66 文件逐字节相同 |
| --- | --- |
| ![Metal 末帧](rendering-66/macos.png) | ![WebGPU 末帧](rendering-66/web.png) |

## 复跑

本机测量对诊断包和常规包分别预构建并校验二进制哈希，复用同一版宿主以避免每轮重复构建。下列常规入口会自行检查构建。也可直接运行 `node tools/three/reference/execution-report.mjs docs/rendering-67` 复核归档，重算汇总无需 GPU。

```bash
export THREE_DIR="$HOME/workspace/three.js"
out=target/r67-repro
mkdir -p "$out/compare"
for host in macos web; do
  node tools/three/reference/execution-abc.mjs "$out/compare" "$host" bloom --abcd
  node tools/three/reference/execution-abc.mjs "$out/compare" "$host" bloom --ad
done
node tools/three/reference/execution-abc.mjs "$out/compare" macos bloom --poses
node tools/three/reference/pose-reads.mjs > "$out/compare/pose-reads.json"
node tools/three/reference/execution-report.mjs "$out/compare" > "$out/compare/summary.json"
node tools/three/reference/orbit-replay.mjs "$out/orbit"
node tools/three/reference/oil-replay.mjs "$out/oil" 3
cargo test --locked --workspace --lib
cargo test --locked -p tide3d-js --lib tree::tree_sdk -- --ignored --nocapture
node tools/three/sdk-usage.mjs
cargo tide verify alpha-1
```
