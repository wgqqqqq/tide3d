# Alpha-2 第六十一轮 · 主相机持久绘制计划与 HUD 局部上传

[研发计划](engine-plan.zh-CN.md) · [同机诊断对比](rendering-61/diagnostics.json) · [A/B/C 明细](rendering-61/abc.json) · [首轮](rendering-61/paired.json) · [反向复测](rendering-61/confirmation.json) · [传输量](rendering-61/packets.json) · [阶段计时](rendering-61/phases.json) · [Web 提交](rendering-61/web-submissions.json)

**《星环熔炉》Metal 完整帧吞吐提高约 15%，WebGPU 下降约 2.7%。** 以 `a18b13c` 同机复跑为基线，主相机 CPU 准备从 0.774 降到 0.727 ms，整个表现回放与预备绘制回放间仍差 1.033 ms。两款游戏的业务代码改动均为 0 行，没有新增配置或平台分支。Metal 仍慢于 WebGPU。

## 普通发布包

Apple M4，macOS 27.2.1，QuickJS + Metal 离屏与无头 Chromium 159.0.8154.113 WebGPU。[游戏入口](../examples/orbit-foundry/main.ts) 和 [维修输入](../examples/orbit-foundry/repair.json) 固定，seed 42，60 Hz，共 482 步。640×400 半浮点主色、4× MSAA、阴影、160×100 提亮及横纵模糊、最终合成和 HUD，每帧五次渲染。关闭录制特性，预编译并核对构建哈希，最多三帧在途。每轮依次跑两个版本的同一宿主，首轮顺序为旧新新旧新旧，复测交换新旧。

| 宿主 | 版本 | CPU P50 / P95 ms | 离屏帧/秒中位数 | 六次范围 |
| --- | --- | ---: | ---: | ---: |
| Metal | R60 | 1.473 / 2.325 | 571.6 | 506–594 |
| Metal | R61 | 1.342 / 1.836 | 657.8 | 618–673 |
| WebGPU | R60 | 0.4 / 0.8 | 846.9 | 826–856 |
| WebGPU | R61 | 0.4 / 0.9 | 823.8 | 730–846 |

每列取六次的中位数。CPU 从帧开始到提交返回，普通包统计含首帧。吞吐包括等位与排空，排除设备和游戏初始化、录制与读图。该值只反映离屏工作量。新旧包的游戏检查点、逐帧绘制与三角形摘要和同端终帧均一致。

Web 首轮新版有两次降到 730、764，反向复测三次为 828、819、846，仍低于该组旧版中位数 847。全部样本保留。R61 单独切换 Web 队列策略，分组提交 1,447 次，844、853 帧/秒，逐次提交 2,411 次，799、813 帧/秒。继续沿用分组提交。这一对照只能说明提交策略有用，尚未定位跨版本回退原因。

## 主相机和整帧差距

诊断版依次执行 ABC、BCA、CAB。A 完整游戏，B 播放 7,295 条表现变更并执行 HUD 重绘，C 回放 Rust 绘制输入并编码提交。每组去掉前 30 帧，先算余下 452 帧的 CPU 均值，再取三次中位数。B 的录制解码和 C 的录制在计时之外。B−C 包括差分应用、参数转换以及执行路径差异，不能全归因于 QuickJS。

| 宿主 | 版本 | A ms | B ms | C ms | B−C ms |
| --- | --- | ---: | ---: | ---: | ---: |
| Metal | R60 | 1.6492 | 1.3431 | 0.1826 | 1.1605 |
| Metal | R61 | 1.3962 | 1.2036 | 0.1711 | 1.0325 |
| WebGPU | R60 | 0.4082 | 0.3852 | 0.1228 | 0.2624 |
| WebGPU | R61 | 0.4102 | 0.3772 | 0.0969 | 0.2803 |

Metal B−C 同机减少 11.0%。[上轮报告](alpha-2-rendering-60.zh-CN.md) 中的 1.119 ms 来自另一轮测量。Web 组 C 降幅大于 B，差距略增，浏览器计时粒度约为 0.1 ms。三组均核对每帧绘制次数与三角形、渲染调用，以及第 1、100、161、201、250、300、410、470、482 帧图像。同端跨版本一致。

另跑一次带计数的 A，观察 Metal 的变化。下表各项有重叠，不能相加或直接据此分摊整帧收益。

| 观测项 | R60 | R61 |
| --- | ---: | ---: |
| 主相机平均耗时 | 0.7735 ms | 0.7273 ms |
| 其中同步 | 0.2324 ms | 0.1920 ms |
| 分类计时 | 0.2154 ms | 0.2269 ms |
| 带 HUD 的合成平均耗时 | 0.2400 ms | 0.2448 ms |
| 482 帧合成纹理有效载荷 | 10,621,696 B | 1,374,608 B |
| 后处理新建绑定组 | 658 | 28 |

主相机同步减少约 17%，分类仍占约 0.23 ms。合成纹理载荷减少 87.1%，合成 CPU 时间没有下降。后续优先跟踪仍在 JS 中的分类、素材检查和合成命令生成，独立检查 Web 尾帧。用普通包继续检验整帧收益。

## 实现边界

1. [Rust DrawPlan](../src/render_world/draws/plan.rs) 为每个视图保存变换槽到各批次行的一对多索引。连续发布时根据树的变化集生成有序矩阵修补，密集变化时直接扫已解析目标。跳帧、重排或拓扑变化重新解析。64 步与全量路径逐帧比较，并测试重复引用、无效身份重试和缩表。预热后主相机每帧平均 185.56 行复用索引，3.35 行重查 ID，29.87 行实际更新矩阵。索引命中不代表对象静止。
2. [SDK 批次](../packages/three/scene-draws.js) 仅复用完整且受保护的普通批次。布局版本、几何、槽位、顺序或所有权失效时重新校验。未变的成员数组只读借用，混入动态对象时先复制。每帧平均 19.21 个批次、188.56 个实例沿用准备结果。此计数与 Rust 行索引有交集。
3. [GamePanel](../packages/engine/ui.js) 保持 JS 字形、像素和绘制语义。原生小面板用 Rust 逐行绘制点阵文字并比较像素。单级 RGBA8、相邻版本和稳定纹理才允许[局部复制](../packages/three/src/targets/patch.rs)。编码器按绘制顺序复制，录制回放保留相同顺序。大范围变化、首次上传、版本跳跃或不支持的路径回到整图。123 次合成纹理上传中 114 次为局部更新，共 715,312 B。载荷不含 GPU 行对齐、暂存分配和 CPU 像素比较。Web 仍上传 10,621,696 B。
4. [Rust 视图准备](../packages/native-js/src/view_prepare.rs) 从同一份双精度矩阵乘积生成 CPU 视锥和 GPU 深度变换。482 帧均使用原生视图，标准主方向光复用 481 次投影。公开输入、输出矩阵和视锥均参与校验，自定义方法保持原路径。复用的是投影数据，阴影仍正常绘制。[材质暂存区](../src/app/bridge/three/materials.rs) 按 App 复用，整批校验通过后才更新槽。主相机每帧平均材质载荷保持 4.78 B。

参考 [Bevy 按视图与实体维护绘制批次](https://github.com/bevyengine/bevy/blob/a0577b5c6a7b208719dd761c5c6a7a539e472a97/crates/bevy_render/src/render_phase/mod.rs#L1158) 和 [three.js r188 以版本和更新范围控制上传](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/src/renderers/webgl/WebGLAttributes.js#L75-L142)。Tide3D 继续由 TS 持有可编辑对象、Rust 持有执行索引、渲染器持有 GPU 资源。未引入框架依赖或样例规则。

## 双端回归

[《星环熔炉》](rendering-61/orbit.json) 的冒险 392 帧、维修 482 帧、超时重开 1,811 帧均完成。业务状态与 R60 一致，跨端非整数坐标最大差约 3.94×10⁻³¹。六张终帧 PNG 与各自基线哈希一致。冒险和超时重开跨端像素相同，维修仅一个像素相差一级。可查看同字节的 [Metal](rendering-59/macos-repair.png) 和 [WebGPU](rendering-59/web-repair.png) 终帧。

[《最后一车灯油》](rendering-61/oil.json) 的直通、绕路分别在第 4,855、8,508 步送达，双桥封闭保持熄灯，战败正常结算。恢复通行路线共 10,800 帧，每帧绑定 1,000 个市场实体，第 4,200 步重开道路，第 8,611 步送达，最终亮灯。双向各四段交替换进程读档，与连续运行结局相同。18 份存档和 18 张终帧的哈希与 R60 同端一致，跨端九组终帧最大通道差为 1。三帧在途路线的绘制和三角形摘要、存档、终帧也与上轮一致。单次在途吞吐为 Metal 814、WebGPU 894 帧/秒。此回归与工程检查部分并行，仅用于检查功能和画面。

**宿主范围**。双端均完成无头逻辑和真实 GPU 离屏渲染，未启动交互窗口、模拟器或真机。没有测量显示刷新率、功耗或温控。

## 复现

在两份检出中设置相同的 `THREE_DIR`，安装仓库要求的构建和浏览器依赖。基线使用 `a18b13c`。以下命令按单版本列出，基线将 `r61` 改为 `r60` 并分别保存输出。比较时按前述顺序交替跑普通构建。

```bash
export THREE_DIR="$HOME/workspace/three.js"
out=target/r61
for host in macos web; do
  node tools/three/reference/execution-abc.mjs "$out/abc" "$host" bloom
  for n in 1 2 3 4 5 6; do
    node tools/three/reference/world-profile.mjs "$out/$host-$n" "$host" pipeline orbit-foundry 3
  done
  node tools/three/reference/world-profile.mjs "$out/trace-$host" "$host" trace orbit-foundry
done
node tools/three/reference/world-profile.mjs "$out/bridge" macos bridge orbit-foundry
for run in immediate1 grouped1 grouped2 immediate2; do
  TIDE_WEB_QUEUE_PROBE=${run%?} node tools/three/reference/world-profile.mjs "$out/$run" web pipeline orbit-foundry 3
done
node tools/three/reference/orbit-replay.mjs "$out/orbit"
node tools/three/reference/oil-replay.mjs "$out/oil" 3
```

在 R61 检出中运行 `node tools/three/reference/execution-compare.mjs /path/to/r60/abc /path/to/r61/abc`。工具读取两版 JSON 和终帧 PNG，核对哈希、工作量、输入、回放和检查点，拒绝混用同版本不同业务包的结果。计时使用各版原有观测代码。仅为获取 [传输计数](rendering-61/packets.json)，在 R60 额外带入 R61 的 `tools/agent/abc.js` 和 `tools/three/reference/execution-abc.mjs` 重跑校验组，保留全部 482 帧总计。该组业务包哈希与原 R60 诊断组不同，未用于时间比较。

**工程检查**。工作区 `cargo test --locked --workspace --lib` 通过 469 项，另跑 17 项忽略测试通过。启用 `frame-tape` 的 three 桥接库 36 项测试与 4 项 GPU 测试通过，诊断宿主的 2 项测试通过。严格 JS 802 项通过，求是之城、OX 和 Hillclimb 三个外部检出依赖项按配置跳过。Rust 格式、相关原生和 Wasm 构建的严格 Clippy、`node tools/three/sdk-usage.mjs` 和 `cargo tide verify alpha-1` 通过。
