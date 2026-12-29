# Alpha-2 第三十三轮 · 通用性回归

[研发计划](engine-plan.zh-CN.md)把通用性作为基础能力的验收条件。本轮以 `49f46c4` 为审查基线，实施提交为 `5c6114d`。未新增玩法。使用 Apple M4、macOS 27.2.1、Chrome 159 WebGPU、QuickJS + Metal 与同机 NSH 里的 WKWebView。原生离屏回放和带窗口的产品验证分开记录。未测手机。

## 计算时间与绘制

过去 `GpuKernel.step()` 请求的步数只有在找到绘制批次时才被消费。可见网格正常，隐藏网格持续随场景渲染时，第 121 个隐藏步报积压超限。现在每个绑定计算都能单独提交。常用调用仍是 `step()` 加 `render()`。

- [SDK](../packages/engine/gpu-kernel.js)只在绑定对象及其祖先上登记待办。移动子树时迁移，释放时取消，无须扫描隐藏子树。可见批次合并推进与投影。其余待办由 [renderer](../packages/three/index.js) 提交。没有绘制时可显式调用 `renderer.flushSimulation(root)`。预热不消耗请求。
- [Rust](../src/instance_kernel.rs) 的 `advance` 在没有视图时使用一行 68 B 的可复用存储，传入可见数 0，不改上一帧的实例缓冲。完整 WGSL 应按可见数限制写入。投影时可传 0 步。独立计算继续用 `compute`。
- `tick` 表示请求，`submittedTick` 表示提交，读回报告才能确认 GPU 状态。两次提交间仍最多积累 120 步。需要暂停时停止请求。切换控制输入前先提交，调用者不绘制且不提交时不会自行运行。新路径需要配套的 Web 或原生宿主。详见 [GPU 计算约定](../packages/engine/GPU-KERNEL.md)。

[生命周期测试](../tools/three/reference/kernel-lifecycle.ts)两端运行同一个包。每次观测比较四个来源，包括始终可见、通过自身或父级或相机层隐藏、零可见前缀、脱离场景单独提交。前 120 步每步累加 2，之后每步累加 5。第 1,000 步全部读回 4,640，复显不增加时间。两端各 8 个检查点全部相符，另覆盖移动子树、移除时释放、预热、重复提交和一帧内离屏相机加主相机。原生一帧只向主画面提交一次。见[原始读回](generality/lifecycle.json)。

## 实例与组件边界

[场景同步](../packages/three/scene.js)校验网格所有权、计数和属性，调用统一的 `submit`。[适配器](../packages/three/instances.js)保留 Rust 借用视图和旧协议支持。私有符号沿用旧标识，新增来源不必在场景遍历中登记类型。[实例通道测试](../packages/three/instance-channel.test.mjs)覆盖非交通数据、父变换、重绑、零实例、提交失败及旧来源。

`@tide3d/engine` 与 `@tide3d/engine/compute` 导出同一 `GpuKernel`。用审查时相同的最小程序经 `bundleGame` 压缩，JS 由 337,823 B 降至 261,028 B，减少 22.7%。路网着色器从 9,630 B 降至 0 B。计量不含 gzip、Wasm、原生宿主或运行内存。[打包测试](../tools/three/native/game.test.mjs)用不同的短入口断言实际保留的模块，避免依赖某个字节数。`Game` 仍包含多种玩法组件，独立性只覆盖已验证的入口。

[整数环路](../crates/tide3d-world/src/traffic/motion.rs)接受距离、间距、分支、检查点和速度策略，只报告过线等事件。不同容量的传送带测试覆盖跨零计数。坐标、默认速度和镜像布局在[双环预设](../crates/tide3d-world/src/traffic/double_loop.rs)，交付统计由兼容层处理。《夜港》显式选择 `MirroredCircuit`。旧名 `Traffic` 继续指向同一构造器。[冻结的 v1 夹具](../tools/three/reference/traffic.test.mjs)检查恢复后的绕行、单次交付、汇合和矩阵。自定义整数环路目前是 Rust API。

## 区域换序与画面核验

`NetworkFlow` 和 `GpuNetworkFlow` 支持 `flow.step({ region: 'east', edge: 1 })`。旧数字参数仍指定首区。每次最多关闭一条边。[掌上城市](../examples/pocket-city/regions.ts)自己指定中心区。选择绘制窗口不会改变模拟槽位。GPU 允许非首区、不连续整区和空窗口，局部裁剪仍需 CPU 路径。映射变化会更新含路表的控制包。

[双端测试](../tools/three/reference/city/kernel-web.mjs)使用 3 区各 8 个对象，两种区域声明顺序各跑 108 步。每端每种顺序都核验 36 个 CPU 状态和 6 个 GPU 报告。观察数依次为 8、8、0、16、8、8。最终 47 次到达、6 次改道、0 次违规。31 个稳定帧的实例上传为零，空窗口仍有其他传输，原生该项最大 452 B。

640 × 400 下，换序与跨宿主的第 6、36 帧截图像素差均为零。默认场景中，32,768 个星体和原始路网在相同两个检查点也一致。另验证 257 个无网格积分器。证据见[区域结果](generality/regions.json)和[基础结果](generality/kernels.json)。这些检查点不代表整段回放或任意材质均像素一致。

## 已有产品回归

- 《夜港》在 Chrome WebGPU 和原生 Metal 窗口各以 1280 × 800 跑 48 个对象。9 个检查点的航运状态一致，覆盖换区、返回、退出后重载和重开。第 634 步共交付 24 次、分流 22 次，校验值 3014497280。
- 《掌上城市》在 Chrome 实际操作两侧控件，验证封路、暂停、恢复、重置、切换到 1 万和 10 万、缩小到 100 个可见实例并恢复。macOS NSH 原生和 WKWebView 以 1360 × 1158 跑 100 档五个检查点，两个大规模档各按浮点与定点两条路径核验四个检查点。21 组尺寸与状态均通过。每种算法只与匹配的 JS 对照比较，城市窗口未取像素对照。十万档第 480 步浮点路径累计 57,157 次到达，定点路径为 57,192 次，不能将两种算法视为等价。详见[产品状态](generality/products.json)。
- 315 个 Node 用例、299 个 Rust 库用例、7 个 GPU 集成用例通过。42 个 TS 示例类型检查、格式检查、Clippy 与 `cargo tide verify alpha-1` 通过。唯一过滤的是 `planar_stream` 的计时基准。本轮验收不评判性能上限。

## 复核

从仓库根目录按[原生宿主准备](../tools/three/native/README.md)、[城市说明](../examples/nsh-city/README.md)和[航运说明](../tools/three/reference/freight/README.md)准备工具。回放使用独立存档目录。

```sh
cargo build --release --locked -p tide3d-js --bin tide-js --bin tide-view --bin tide-agent
node tools/three/build.mjs
cargo test --locked -p tide3d -p tide3d-world -p tide3d-three -p tide3d-js --lib -- --include-ignored --test-threads=1
cargo test --locked -p tide3d --test planar_stream -- --ignored --skip bench_ --test-threads=1
node --test packages/engine/*.test.mjs packages/engine/test.mjs packages/three/*.test.mjs tools/three/native/game.test.mjs tools/three/reference/{traffic,freighters}.test.mjs examples/nightport/operations.test.mjs
node tools/three/sdk-usage.mjs
node packages/three/stream-check.mjs
node tools/three/reference/kernel-lifecycle.mjs
p=tools/three/reference/city
node "$p/kernel-check.mjs"
node "$p/kernel-web.mjs"
node "$p/kernel-web.mjs" --regions
node "$p/parity.mjs" --native
node "$p/regions-parity.mjs"
cargo tide verify alpha-1
FREIGHT_OUT="$(mktemp -d)" node tools/three/reference/freight/run.mjs voyage web,macos 48 1
bash "$p/apple.sh" macos
node "$p/compare.mjs"
for n in 10000 100000; do
  node "$p/compare.mjs" --count "$n"
  node "$p/compare.mjs" --count "$n" --kernel
done
# 在另一终端启动 python3 -m http.server 47866 --bind 127.0.0.1 --directory target/city/site
node "$p/input.mjs"
node "$p/input.mjs" --scale
node "$p/input.mjs" --scale --kernel
```
