# Alpha-2 第 68 轮 · 从 Rust 位姿到完整帧

[基线 R67](https://github.com/wgqqqqq/tide3d/commit/4b06a0136729f3f5f8c1bb882096e2c234d19014) · [星环熔炉](rendering-68/orbit/summary.json) · [棱潮](rendering-68/prism/summary.json) · [新旧包复测](rendering-68/paired/summary.json) · [场景树](rendering-68/tree.json) · [灯油回归](rendering-68/oil.json)

**最清楚的收益在原生端的密集运动。** 1,024 个普通对象同时改变高度和朝向时，《棱潮》Metal 发布包的行为图路径从上版 429.5 提升到 541.8 FPS，整帧 CPU 从 1.425 降至 0.940 ms。同版普通 TS 为 122.3 FPS。后者包含此前各轮的累积差异。只有 8 个受托对象的《星环熔炉》没有显示稳定的整帧优势。Web 仍有矩阵复制成本。

![棱潮 · Metal，96 步反向波浪后的末帧](rendering-68/prism/macos.png)

## 写法与执行边界

沿用 [SceneBehavior](../packages/three/README.md) 和普通的 Mesh。少量、经常被游戏代码读取的位置可直接写属性。对持续运动、主要由渲染器消费的对象，可以在创建关卡时描述一次计算。

~~~ts
const motion = level.own(new T.SceneBehavior(({ time, transform }) => {
  for (const { mesh, phase, facing, speed } of blades) {
    const wave = time.mul(speed).add(phase);
    transform(mesh, {
      position: { y: wave.sin().mul(1.22).add(1.7) },
      rotation: { y: wave.cos().mul(1.15).add(facing) },
    });
  }
}));
~~~

每个固定步只需调用 `motion.update(seconds)`。绝对时间、交互和反转规则由游戏决定。一个绑定独占完整局部变换，销毁时归还原对象。按轴混用不同写入方应选择 `bind`。两端游戏代码相同。[场景实现](../examples/prism-tide/installation.ts) 同时给出属性写法。测试入口和样例断言集中在[对照工具](../tools/three/reference/execution-scenes.mjs)中。

## 从热点到实现

R67 的原生树可直接消费 Rust 位姿，仍向 QuickJS 写回 147,930 个矩阵元素。扩大到《棱潮》后，这个数达到 985,406。第一次跟踪还发现，预热时检查绕序读取了所有对象，随后绘制队列只检查版本也会触发矩阵取值。本轮将版本检查与取值分开。

| 源码对照 | 本轮实现与失效条件 |
| --- | --- |
| NSH `7bfe3d5a7` 的 `crates/nsh-core/src/animation/animator.rs` 146–161、548–579 及 `crates/nsh-platform-macos/src/animation.rs` 65–100。three.js r188 的 `src/core/Object3D.js` 1160–1233 和 `src/math/Matrix4.js` | [原生扫描](../packages/native-js/src/tree/scan.rs)在私有矩阵保留最后值，合并未读元素的脏位。首次内部读取补写，反复读取或公开数组改为即时同步。[版本检查](../packages/three/scene-draws.js)不再强制取值。对象离树、重挂、换渲染器时，悬挂的快照不会跟着槽位复用。 |
| NSH 同版 `crates/nsh-core/src/animation/graph.rs` 1273–1318 和 FixedBitSet 0.5.9 的 `src/lib.rs` 中最低置位遍历 | [Rust 行为图](../crates/tide3d-core/src/behavior.rs)将更新队列分成 64 节点一组，堆只维护有任务的组，组内按位顺序执行。稀疏修改无需扫描整张图。计算失败回滚并清空待办。 |
| Bevy [持久绘制分组](https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/render_phase/mod.rs#L1146-L1165) 和 Filament [按视图整理可见对象](https://github.com/google/filament/blob/4ba9a34739acd325f3fad13cbd5fde3ca8b33eac/filament/src/details/View.cpp#L885-L916) | [绘制计划](../src/render_world/draws/plan.rs)在大范围变化时顺序走常驻组，稀疏变化继续用反向索引。视图与世界版本均未变才复用分类。矩阵独立更新直接写[常驻行](../packages/three/src/stream.rs)，布局、槽位或大批颜色改变仍走完整校验。大量离屏节点变化可能造成额外比较。 |
| Bevy 0.18.1 的 `crates/bevy_transform/src/systems.rs` 51–78、109–154，three.js 的 `updateMatrixWorld` | 两端复用 [Rust 位姿表](../packages/three/src/behavior/poses.rs)和局部变换合成。QuickJS 直接交给 Rust 树。[Web](../packages/three/pose-matrices.js)首次需要矩阵时整图复制，每版本复用一份，父层级和相机仍由 three.js 处理。自动 XYZ 普通对象适用，手工矩阵、枢轴和自定义更新等保留属性路径。 |

## 方法与可比性

Apple M4。macOS QuickJS + Metal 离屏，Chromium 159.0.8154.113 无头 WebGPU。640 × 400，4× MSAA，Bloom，每帧 5 次渲染，最多 3 帧在途，种子 42。预构建诊断和常规包，校验引擎源码与宿主产物哈希后复用。两端都使用真实 GPU，均未创建交互窗口。

- 《星环熔炉》482 步，8 个位姿，含游戏逻辑、HUD 和灯光。独立样例《棱潮》96 步，16 圈共 1,024 个普通 Mesh，共享一份叶片几何和六种表面材质。第 65 步按空格反向，最后回到第 32 步相位。96 帧共 98,304 次姿态变化，主相机准备 95,697 个实例。对象数不能当作实际可见数。
- 每种路径四次。CPU 为单次去掉前 30 或 16 帧后的均值，再取四次中位数。FPS 为完整序列的四次中位数，含第一帧和队列排空，排除宿主启动、预录和截图。离屏吞吐受 CPU、GPU 与队列共同影响，不等于屏幕刷新率，也不能由 CPU 列取倒数得到。
- A 是普通 TS 属性更新，D 是同输入的实时 TS 规则和 Rust 行为图。B 回放表现变化，C 回放已录制绘制命令。B、C 仅用于定位开销。所有组使用 Tide3D 渲染器。这里没有单独测原版 three.js 渲染器。

### A/B/C/D 诊断包

按 ABDC、BCAD、CDBA、DACB 执行。每格为整帧 CPU 毫秒 / FPS。

| 场景与宿主 | A | B | C | D |
| --- | ---: | ---: | ---: | ---: |
| 星环熔炉 · Metal | 1.045 / 873.0 | 1.034 / 859.8 | 0.168 / 1130.8 | 1.147 / 780.0 |
| 星环熔炉 · WebGPU | 0.358 / 822.8 | 0.353 / 902.7 | 0.082 / 1089.6 | 0.367 / 796.3 |
| 棱潮 · Metal | 6.661 / 135.7 | 8.400 / 109.9 | 0.115 / 905.6 | 0.899 / 547.4 |
| 棱潮 · WebGPU | 0.629 / 516.6 | 0.568 / 573.6 | 0.081 / 1113.0 | 0.628 / 553.7 |

### 常规发布包

关闭命令录制，按 ADDA、ADDA 执行。R67《星环熔炉》使用[上轮归档](rendering-67/summary.json)，《棱潮》使用 [R67 原引擎](rendering-68/baseline)加同一份新负载实跑。对照前校验输入、硬件、浏览器、工作量、状态和图像。

| 场景与宿主 | R67 D FPS | R68 A FPS | R68 D FPS（四次范围） | D 较 R67 | R68 A → D 整帧 CPU ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| 星环熔炉 · Metal | 851.6 | 730.2 | 744.1（671–805） | −12.6% | 1.203 → 1.219 |
| 星环熔炉 · WebGPU | 881.7 | 811.9 | 809.7（788–827） | −8.2% | 0.408 → 0.417 |
| 棱潮 · Metal | 429.5 | 122.3 | 541.8（437–567） | +26.1% | 7.035 → 0.940 |
| 棱潮 · WebGPU | 576.9 | 529.2 | 516.7（464–582） | −10.4% | 0.595 → 0.671 |

《棱潮》Metal D 的游戏步从上版 0.134 降至 0.090 ms，渲染侧 CPU 从 1.221 降至 0.793 ms。另做相同构建、相同行为图的 PDDP、PDDP 对照。P 关闭直连并将变换分量交给 JS。P → D 在《棱潮》从 123.6 升到 545.9 FPS，在《星环熔炉》从 785.2 到 771.3 FPS，后者有一次 D 仅 409.2 FPS，已保留全部记录。单看回写计数无法推断小场景收益。

### 同期复测

首轮《星环熔炉》A 和 D 同时低于历史值。为检查时间段对结论的影响，在回归及构建结束后重新运行两版常规包，每版均跑完整 ADDA、ADDA。依次为《星环熔炉》Metal 旧→新、WebGPU 新→旧，《棱潮》WebGPU 新→旧、Metal 旧→新。表中为 FPS，保留[全部原始记录](rendering-68/paired)。

| 场景与宿主 | R67 A | R68 A | R67 D | R68 D | D 跨版 | R68 D 相对 A |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 星环熔炉 · Metal | 753.8 | 869.8 | 722.9 | 801.3 | +10.9% | -7.9% |
| 星环熔炉 · WebGPU | 794.7 | 890.6 | 850.1 | 863.7 | +1.6% | -3.0% |
| 棱潮 · Metal | 122.9 | 124.0 | 424.1 | 487.6 | +15.0% | +293.3% |
| 棱潮 · WebGPU | 548.6 | 529.4 | 543.1 | 537.8 | -1.0% | +1.6% |

《棱潮》Metal 的跨版改进在两批里方向一致。复测中 D 组 CPU 从 1.426 降至 1.119 ms，吞吐提高 15.0%，相当于同版 A 的 3.93 倍。两批数据只能说明本机这类密集动画能从 Rust 执行中获益。《星环熔炉》两批的跨版排序翻转，同期 D 在两端均慢于同版 A。小场景应保留简单的属性写法。Web《棱潮》两批 D 都低于上版，幅度分别为 10.4% 和 1.0%。复制量增加有直接证据，尚未单独测出复制对 FPS 的贡献。

## 哪些工作还在做

**QuickJS 矩阵。** 以下为主相机 D 组的标量元素次数。延迟列记录进入待发布状态的变化量，补写列仅包含到最后一次统计时已被读取的部分。重复更新可合并，最后一次统计后的读取和析构不在范围内。

| 场景 | R67 即时 | R68 即时 | R68 延迟 | R68 补写 | 统计期内写入减少 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 星环熔炉 | 147,930 | 92,574 | 55,356 | 395 | 37.2% |
| 棱潮 | 985,406 | 12,312 | 973,094 | 5,120 | 98.2% |

《棱潮》仍有 3,146,016 次矩阵检查。主相机上报的 GPU 传输字节与 R67 持平，Metal 为 342,847，WebGPU 为 7,666,236。4,096 行矩阵专项验证了密集修改不重新分配常驻数组、不分配临时整表，重复相同更新上传 0 字节。此项也不等于整帧上传为零。

**行为图跨语言传输。** 汇总 JSON 的 `live` 统计实际更新和读取，`behavior` 含逐步验证额外读取。以下用无录制详细帧计算返回包、位姿快照和渲染期局部矩阵载荷。排除建图、输入、析构、其他桥调用和 GPU 上传。R67 Web 使用属性写回。

| 场景 | 留在 Rust 的分量变化 | 发布到 JS 的分量变化 | 原生合计 B | R67 Web 合计 B | R68 Web 矩阵 B | R68 Web 合计 B |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 星环熔炉 | 8,399 | 92 | 66,640 | 147,448 | 481,280 | 547,920 |
| 棱潮 | 198,656 | 0 | 109,600 | 3,180,824 | 12,582,912 | 12,692,512 |

《星环熔炉》[独立读取探针](rendering-68/orbit/pose-reads.json)测得原生渲染 482 帧读取 0 次局部位姿，初始快照 8 次，游戏步主动查询 470 次。《棱潮》含初始化的 97 次更新，初始快照读取 1,024 个位姿。Web 的每个活跃图在版本变化后首次更新矩阵时复制全部行，每行 16 个双精度数。即使每个对象只改变两个分量，也会复制 128 字节。多视图可以复用这一批数据。后续应优先验证 Web 侧能否直接消费 Wasm 的连续矩阵区，并保留内存增长、普通对象混排和公开查询的正确性。

## 功能、画面与宿主

- **逻辑**。A/D 逐步核对玩法与表现。《星环熔炉》2,381 个初始通道与 7,295 个变化，《棱潮》8,351 个初始通道与 196,608 个变化。两场景的最大绝对误差在 Metal 为 1.11 × 10⁻¹⁶，WebGPU 为 4.44 × 10⁻¹⁶。普通入口[三条路线](rendering-68/replay.json)各跑 392、482、1,811 步，状态和图像差异与 R67 一致。
- **画面**。每场景每端 9 个采样帧、末帧 PNG、逐帧绘制与三角形序列在 A/B/C/D 中一致。同一宿主的发布包与上版图像也一致。[棱潮 Web](rendering-68/prism/web.png)与 [Metal](rendering-68/prism/macos.png) 解码后[末帧差异](rendering-68/prism/image.json)为 0。《星环熔炉》普通维修路线末帧两端仅一个像素相差一个色阶，其他两条末帧一致。未逐像素比较所有中间帧。
- **持续世界**。《最后一车灯油》直达、绕行、封路、失败和重新通航通过。双端各跑 10,800 帧，重新通航后第 8,611 步到货、第 9,450 步点灯。交替跨进程恢复、重开及三帧在途重放通过，最大位置差 3.55 × 10⁻¹⁵。18 份存档和 18 张末帧图的哈希分别与 R67 一致。该组仅作功能回归。
- **自动化**。Rust 库 501 项、另行执行的 17 项专项测试、7 项核心文档测试、格式检查与涉及库的 Clippy 均通过。严格 JS 859 项通过，未指定求是之城、OX 和 Hillclimb 外部检出路径的 3 项跳过。SDK 用法检查覆盖 46 个样例，Alpha-1 验证和《棱潮》96 步无渲染逻辑模拟通过。后者与前面的真实 GPU 离屏渲染分开验证。
- **宿主范围**。全程无窗口。未验证交互窗口、移动真机、长时热稳定、功耗或 GPU 时间戳。这里的 1,024 个动态对象只验证连续变换，不能代表 1,024 个自主 NPC 的模拟容量。

## 复跑

新旧包复测使用独立的 R67 工作目录和该版本的发布产物。旧目录加入同一份《棱潮》及测量入口，只将对照脚本里 D 组保留位姿的断言限定在 macOS，旧版 Web 沿用全量属性发布。每组复测结果先单独核对上版输入和状态，再与首批的图像、抽样、绘制序列、行为变化及对应引擎版本核对。复核归档时可将场景目录复制到临时目录，覆盖其中两份常规包记录为 [R68 同期记录](rendering-68/paired/68)，用对应的 [R67 同期目录](rendering-68/paired/67) 作为汇总脚本的第三个参数。

下列命令使用普通构建入口。测量时应关闭其他高负载任务，依次执行。归档摘要可直接用末两条命令复核，无需 GPU。

~~~bash
export THREE_DIR="$HOME/workspace/three.js"
for scene in orbit prism; do
  d="target/r68-repro/$scene"
  for host in macos web; do
    node tools/three/reference/execution-abc.mjs "$d" "$host" bloom --abcd "$scene"
    node tools/three/reference/execution-abc.mjs "$d" "$host" bloom --ad "$scene"
  done
  node tools/three/reference/execution-abc.mjs "$d" macos bloom --poses "$scene"
  if [ "$scene" = orbit ]; then
    node tools/three/reference/pose-reads.mjs > "$d/pose-reads.json"
  fi
  node tools/three/reference/execution-report.mjs "$d" > "$d/summary.json"
done
node tools/three/reference/orbit-replay.mjs target/r68-repro/replay
node tools/three/reference/oil-replay.mjs target/r68-repro/oil 3
cargo test --locked --workspace --lib
cargo test --locked -p tide3d -p tide3d-js -p tide3d-three --lib -- --ignored --test-threads=1
cargo test --locked -p tide3d-core --doc
node tools/three/build.mjs
node tools/three/sdk-usage.mjs
TIDE_DETAIL_GPU=1 TIDE_ATMOSPHERE_GPU=1 TIDE_SCATTER_GPU=1 TIDE_PREFAB_GPU=1 TIDE_OVERLAY_GPU=1 \
  node --unhandled-rejections=strict --test --test-concurrency=2 $(git ls-files '*.test.mjs') packages/engine/test.mjs
cargo tide verify alpha-1
cargo tide simulate --entry examples/prism-tide/main.ts --input examples/prism-tide/wave.json --ticks 96 --headless --json
node tools/three/reference/execution-report.mjs docs/rendering-68/orbit bloom docs/rendering-67
node tools/three/reference/execution-report.mjs docs/rendering-68/prism bloom docs/rendering-68/baseline
~~~
