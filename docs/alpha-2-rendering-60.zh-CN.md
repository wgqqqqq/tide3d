# Alpha-2 第六十轮 · 主相机增量与持久后处理

[研发计划](engine-plan.zh-CN.md) · [A/B/C](rendering-60/abc.json) · [发布包](rendering-60/paired.json) · [传输量](rendering-60/packets.json) · [阶段计时](rendering-60/phases.json) · [Web 提交实验](rendering-60/web-submissions.json) · [熔炉](rendering-60/orbit.json) · [灯油](rendering-60/oil.json)

**原生渲染准备仍是主要差距。** [R59](alpha-2-rendering-59.zh-CN.md) 记录的 B−C 约为 1.37 ms。本轮复跑基线 `b4e2a07` 得到 1.316 ms，更新后为 **1.119 ms**，按本次复跑减少约 15%。两款游戏均未修改，没有新增游戏侧配置。Metal 完整游戏的离屏吞吐仍低于 WebGPU。

## 怎么测

Apple M4，macOS 27.2.1，QuickJS + Metal 离屏纹理与无头 Chromium 159.0.8154.113 WebGPU。用《星环熔炉》同一个 [TS 入口](../examples/orbit-foundry/main.ts) 和 [维修输入](../examples/orbit-foundry/repair.json)，seed 42，482 步，每步 1/60 秒。640×400 半浮点主色，4× MSAA 和阴影，160×100 提亮和横纵模糊，最后合成与 HUD。每步五次 SDK 渲染。两端跑同一个业务包，诊断与常规构建分开记录哈希。全程无头，无模拟器。

队列最多三帧在途，连续提交。CPU 区间从处理一帧开始到提交返回。吞吐按 482 帧除以首帧开始至队列排空的总时长计算，包含等位和排空，排除设备初始化、游戏创建、录制和截图。离屏帧率不能外推到窗口刷新率、手机续航或真机温控。

### A/B/C 诊断

| 宿主 | 版本 | A 完整游戏 ms | B 表现差分回放 ms | C Rust 绘制输入回放 ms | B−C ms |
| --- | --- | ---: | ---: | ---: | ---: |
| Metal | R59 复跑 | 1.8763 | 1.5508 | 0.2350 | 1.3158 |
| Metal | R60 | 1.6180 | 1.3072 | 0.1886 | 1.1186 |
| WebGPU | R59 复跑 | 0.4723 | 0.4454 | 0.1221 | 0.3233 |
| WebGPU | R60 | 0.4467 | 0.4162 | 0.0985 | 0.3177 |

依次执行 ABC、BCA、CAB。各组去掉前 30 帧后取 452 帧 CPU 均值，再取三次的中位数。A 执行真实业务。B 保留应用 7,295 次表现变更和 HUD 重绘的成本，约 3.54 MB 数据的解码在计时前完成。C 在单独录制后重建渲染器，执行资源和绘制输入，包含 GPU 编码与提交。B−C 还含应用差分、参数转换、执行路径和预热差异，不能全部归给 JS。Web CPU 时钟约 0.1 ms，Web 上的微小差额不足以证明稳定提速。

分别校验每帧绘制次数、三角形、SDK 渲染次数和第 1、100、161、201、250、300、410、470、482 帧图像。新旧版本和三组之间同端均一致。详细计数另跑一次 A，截图和计时插桩不进入上表。旧版的传输字节复核仅带入 R60 的 JS 观测代码。

### 普通发布包

| 宿主 | 版本 | CPU P50 / P95 ms | 离屏帧/秒中位数 | 三次范围 |
| --- | --- | ---: | ---: | ---: |
| Metal | R59 复跑 | 2.034 / 3.513 | 435 | 365–515 |
| Metal | R60 | 1.496 / 2.364 | 568 | 530–582 |
| WebGPU | R59 复跑 | 0.5 / 0.9 | 772 | 730–783 |
| WebGPU | R60 | 0.4 / 0.9 | 814 | 788–832 |

关闭 `frame-tape`，顺序为旧、新、新、旧、新、旧。CPU 包含首帧，各列独立取中位数。逐帧绘制与三角形摘要、同端最终 PNG 和游戏检查点一致。Metal 旧版这次波动很大，R59 上次实际为 522–525 帧/秒。不能把此次中位数差直接当作稳定增幅。Web 普通构建相对本次基线改善，尚未稳定超过 R58 的 821 帧/秒。诊断版 Web A 的吞吐中位数从 800 降到 776，保留这项反向结果。

由于第一批旧版数据离散，全部工程检查结束后又做了[反向复验](rendering-60/confirmation.json)，顺序为新、旧、旧、新、旧、新。第二批 Metal 中位数为 475 → 574，WebGPU 为 783 → 834 帧/秒。保留两批全部样本。**每个版本每端共六次，中位数如下**。

| 宿主 | R59 → R60 离屏帧/秒 | R59 → R60 CPU P50 ms | R59 → R60 CPU P95 ms |
| --- | ---: | ---: | ---: |
| Metal | 473 → 572 | 1.806 → 1.479 | 3.194 → 2.411 |
| WebGPU | 781 → 823 | 0.45 → 0.40 | 0.90 → 0.80 |

## 四项改动和边界

1. **原生渲染准备**。普通单绘制路径由 [QuickJS 绑定](../packages/native-js/src/targets_prepare.rs) 用双精度计算模型视图和法线矩阵，在读取实时 uniform 前更新可观察结果。独立根相机复用前核对位姿和三套矩阵。自定义方法、手工矩阵等走通用路径。非透明且不请求裁剪的私有全屏滤镜由 [Rust](../packages/native-js/src/targets_compact.rs) 补全固定布局，JS 保留资源与实时 uniform 检查。HUD 叠加和自定义 Shader 保留原场景语义。熔炉三次中间滤镜的命令与参数合计从 1,156 B 降到 232 B/帧。该游戏用了固定布局，未命中普通单绘制矩阵优化。
2. **持久后处理**。两个后端共用[不可变快照缓存](../packages/three/src/targets/cache.rs)，对照目标布局、完整绘制命令和 uniform 字节。相同目标在同次提交中可先后使用不同参数。资源替换或释放时失效。最多保留 16 项，每项最多 144 个命令字和 16 KiB uniform，较大输入走常规准备。混合层单独处理。两端累计各 1,928 次独立 Shader 绘制中有 1,816 次命中，112 个新 uniform 缓冲共初始化 349,440 B，新建绑定组 658 次、复用 3,681 次。`passStats` 按上述五个计数排列。这些是编码计数，不代表实际显存总量。
3. **增量协议**。[场景提取](../packages/three/scene.js) 为受保护的普通批次直接续订资源并共用材质槽。光照、阴影、透明顺序和特殊输出逐视图生成。[Rust](../packages/three/src/materials.rs) 保存最近一次成功离屏提交的材质行。全表每槽 32 B，稀疏更新每个变更槽 36 B，稳定时零载荷。版本过期时同帧重传，失败不发布新版本。两端主相机平均 13.396 个槽，预热后材质表从每帧 428.67 B 降至 4.78 B。该数字不含几何、实例、相机视图或贴图。
4. **Web 提交与回退**。[Web 后端](../packages/three/src/web.rs) 在同步后处理链中复用相邻离屏 Shader 的编码器。切相机、计算、画布、等待和退出都提交。嵌套作用域和异常退出有测试。独立绘制保留立即提交，C 回放显式记录边界。受控实验只切换合并开关，顺序为立即、合并、合并、立即。队列提交从 2,411 次降至 1,447 次，每帧少两次。两组分别为 763 / 812 与 840 / 819 帧/秒。合并组每帧等位 0.650 / 0.650 ms，立即组 0.700 / 0.588 ms。能确认提交减少，无法从两次采样断定 GPU 执行或回调延迟改善。

## 剩余开销

详细 A 的 Metal 主相机平均 0.905 ms，提亮与两次模糊共 0.129 ms，带 HUD 的合成 0.273 ms。Web 分别为 0.252、0.032、0.066 ms。Metal 主相机每帧平均复用 191.76 个对象，仍扫描 10.98 个。主相机分类约 0.244 ms，同步约 0.266 ms。下一步优先验证稳定批次能否保留完整绘制准备结果，以及 HUD 变化能否只更新自己的数据。

另一组逐帧等待探针的 Metal / Web 渲染时间为 1.115 / 0.402 ms。独立绑定探针记录每帧 43.54 次同步调用，含转换共 0.297 ms，回调余量 1.257 ms 还包含分派、GC 和未覆盖的调用。各诊断区间重叠，不能相加或直接从 B−C 扣除。

## 游戏回归

**《星环熔炉》**。两端均完成冒险 392 帧、维修 482 帧和超时重开 1,811 帧。每帧五次渲染。六张终帧 PNG 和同端 R59 哈希一致。冒险和超时重开跨端 RGB 完全一致，维修仅有 1 个像素差 1 级。业务状态与 R59 一致，跨端非整数坐标最大偏差约 3.94×10⁻³¹。可直接查看相同字节的 [Metal](rendering-59/macos-repair.png) 和 [WebGPU](rendering-59/web-repair.png) 终帧。

**《最后一车灯油》**。两端各跑直通、绕路、双桥封闭、战败和恢复通行。直通与绕路分别在第 4,855、8,508 步送达。双桥封闭时未交货，战败路线失败。恢复通行路线每帧绑定 1,000 个市场实体，共 10,800 帧，第 4,200 步重开道路，第 8,611 步送达，最终灯亮。两个方向各用四段新进程交替跨端读档，最终存档与完整路线一致。全部 18 张同端 PNG 和 18 份存档哈希均与 R59 一致。跨端九组终帧最大通道差值为 1。三帧在途回放与逐帧等待版本的检查点、终帧和存档相符，逐帧绘制及三角形摘要也与 R59 相同。灯油回归与工程检查部分并行，仅作功能与画面验收。该路线单次在途回放测得 Metal 775、WebGPU 883 帧/秒，低于 R59 记录的 806、890，未在此游戏证明整帧提速。

## 如何复现

在仓库根目录设置 `THREE_DIR` 指向本地 three.js 源码，使用已安装原生工具依赖的环境。对旧版另取 `b4e2a07`。A/B/C 的计时在每个版本的原始代码上运行。复核旧版传输量时，额外带入新版本的 `tools/agent/abc.js` 和 `tools/three/reference/execution-abc.mjs`，只读取校验组的 `passMeans`。队列对照只在 R60 运行。

```bash
export THREE_DIR="$HOME/workspace/three.js"
for host in macos web; do
  node tools/three/reference/execution-abc.mjs target/r60/abc "$host" bloom
  for n in 1 2 3; do
    node tools/three/reference/world-profile.mjs "target/r60/$host-$n" "$host" pipeline orbit-foundry 3
  done
  node tools/three/reference/world-profile.mjs "target/r60/trace-$host" "$host" trace orbit-foundry
done
node tools/three/reference/world-profile.mjs target/r60/bridge macos bridge orbit-foundry
for run in immediate1 grouped1 grouped2 immediate2; do
  TIDE_WEB_QUEUE_PROBE=${run%?} node tools/three/reference/world-profile.mjs "target/r60/$run" web pipeline orbit-foundry 3
done
node tools/three/reference/orbit-replay.mjs target/r60/orbit
node tools/three/reference/oil-replay.mjs target/r60/oil 3
```

单版本命令如上。成对测量时按表中顺序在两份检出间交替，预编译并校验 release 文件哈希，普通构建关闭录制特性。原始记录中 `engineId` 覆盖宿主和 Rust 源文件，`buildId` 覆盖 SDK 与游戏。两次运行间有其他负载时应同时看 CPU、等位、吞吐和离散程度。

**工程检查**。工作区 Rust 库 462 项通过，单独执行 17 项忽略测试。启用 `frame-tape` 的 three 桥接库 36 项普通测试和 4 项 GPU 测试通过，另有 2 项时间戳测试。严格 JS 795 项通过，求是之城、OX、Hillclimb 三个外部项目按配置跳过。Rust 格式、原生与 Wasm 诊断构建严格 Clippy、`node tools/three/sdk-usage.mjs` 和 `cargo tide verify alpha-1` 均通过。未验收窗口交互、移动端真机或功耗。
