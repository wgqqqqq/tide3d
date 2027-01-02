# Beta-4 · 港城同构对测与移动长测

**桌面完成四档，双真机仍待验。** 万人档在本机实测的队列完成时间中位数为 A 3.60、B 3.70、C 6.00、D 8.51 ms。原生组在街景、存档和退出跟车时仍有长帧。不能由这组离屏结果推断手机显示帧率或容量倍数。

[工程计划](engine-plan.zh-CN.md)要求先固定工作负载。[正式游戏](../examples/tide-harbor/main.ts)和所有对照都保留 5×5 车道、100 节点人行道、480 辆车、480 张订单、六站库存、380 栋建筑、分区流送、五份外部资源、BC7 归档、HUD、视角切换和防守规则。仅四档中的行人数不同，依次为 1,520、4,520、7,520 和 9,520。所有实体持续模拟，地图按窗口提交，街景提交全部行人。

| 组 | 宿主和渲染 | 路网和交付 | 实例提交 |
| --- | --- | --- | --- |
| A | Chrome，three.js r188 WebGL2 | [JS 车道分桶与账本](../tools/three/reference/harbor/network.mjs) | 直接写入上游实例缓冲区 |
| B | 与 A 相同 | Rust/Wasm | [同步可见前缀](../tools/three/reference/harbor/wasm.mjs) |
| C | Chrome，Tide3D WebGPU | 与 B 同一 Wasm | SDK 直接绑定 |
| D | macOS，QuickJS/Metal | 原生 Rust | 与 C 使用字节相同的脚本和绑定接口 |

A 在预处理材质和音频初始化时也可以用 Wasm。对照工具拦截模拟服务，A 若创建任何 Wasm 网络或交付账本就报错。A 的 [RegionFlow](../tools/three/reference/city/regions.js) 对每条有向车道维护队尾和前后车索引，用类型化数组保存位置、速度、等待时间和路口优先权。初始化与读档需要排序。固定路网下，每步扫描实体和节点，单车只查直接前车，插入、离开只修改邻接索引。等候同龄按稳定车号裁决。封闭边集合变化才切换路径表，重新排序或重复同一条边不会触发重算。等长边用分层 BFS，其余用加权全对最短路。`O(N)` 指稳定路权下的跟车与交付，不包含拓扑、存档和绘制。

## 复跑

本次使用 macOS、Apple GPU、支持 WebGPU 的 Chrome、Node 22.18+、Rust 与 Wasm 构建环境。[打包器](../tools/three/native/upstream.mjs)按锁定版本读取 three.js r188，已有源码可用 `THREE_DIR` 指向本地 Git 仓库。以下命令从仓库根目录执行。`--audit` 只取万人档证据，`--sweep` 含四档证据和计时。不加参数则只对万人档做完整对测。

```sh
node --test tools/three/reference/harbor-abcd.test.mjs
node tools/three/build.mjs
node tools/three/reference/harbor/parity.mjs
node tools/three/reference/beta4-harbor-abcd.mjs --audit
node tools/three/reference/beta4-harbor-abcd.mjs --sweep
```

- [逻辑对照](../tools/three/reference/harbor/parity.mjs)单独推进 3,100 步，核对 7 组路权下 625 对起终点、每步统计、16 处共 160,000 份实体状态和 29,628 个可见矩阵。第 1,000 步互换 JS 和 Wasm 存档后继续，最终 415 单签收，油单第 2,273 步到达，行人完成 2,629 趟。该封路脚本与下方游戏任务不同。
- [四组基准](../tools/three/reference/beta4-harbor-abcd.mjs)每档先各跑一次有读回的证据局。再按 `ABDC`、`BCAD`、`CDBA`、`DACB` 顺序交替启动独立计时进程。每组每轮 1,600 步，一步一帧。1–100 步单列热身，101–1,590 步合计每组 5,960 帧，含第 1,000 步存档和点灯胜利。最后 10 步终局冻结，排除在统计之外。计时局无截图和检查点读取，存档读回和终态核对放在计时区间外。
- `target/beta-4/abcd/<人数>/workload.json` 在运行前冻结输入、资产版本、脚本、Wasm 与引擎摘要。`evidence.json` 记录像素和绘制统计，`report.json` 记录机器、设备和分段结果，`A-proof.json` 至 `D-proof.json` 保存检查点，`A-1.json` 至 `D-4.json` 保存逐帧数据。只取证据时写入 `target/beta-4/audit/`。任一断言失败都不会生成该次完整报告。

## 任务与画面

[同一条输入](../tools/three/reference/harbor/mission.mjs)先封五桥再重开。第 120 步五个路障全部显示，油车无路径且 ETA 为空。第 240 步射线选到 `veh-0259`，下一步封 22 号边。第 245 步复查路线从 `7→2` 变为 `7→6→1→2`，预计余时从 6.61 增至 14.22 秒。第 300 步跟车，350 步退出。第 540 步仍在冷却，555 步才击退。第 1,300 步提前点灯失败，1,311 步油单签收，1,350 步距离仍超过 22 m，点灯再被拒绝。第 1,505 步普通车签收，第 1,590 步近场点灯，北码头库存 64，守灯人保有 3 HP。单车库存加一与跨进程恢复另见 [Beta-2](beta-2.zh-CN.md)。

[证据校验](../tools/three/reference/harbor/audit.mjs)逐项比较 23 个检查点的状态、相机、可见场景网格清单、材质、光源和三角形。只忽略逐进程生成的贴图对象 UUID，浮点容差 1e−9。四档共 144 张图。A/B 每张 RGB 完全相同，C/D 最大通道差 1/255。跨 WebGL2/WebGPU 的平均通道绝对误差最高 1.396/255，任一通道差超过 16 的像素比例最高约 1.802%，局部峰值 239/255。跨渲染器门槛分别小于 2/255 和 2.5%。人工查看万人档四组共 36 张图，核对全封、改道、跟车、袭击、街景、码头、提前点灯、到达东岸和终局，HUD 无截断。所有计时局的终态与对应证据局一致，同档第 1,000 步存档逐字节一致。万人档存档 SHA-256 为 `eeaba3551238167fa66dac8854afe3893769ba0a1b9f171a99ccba04d223b518`。

**画质边界。** [统一对测预设](../tools/three/reference/harbor/common.js)保留黄昏天色、车灯、立面和 1024² PCF 阴影，在 640×400 关闭 MSAA。统一使用滚动法线水面、指数雾与灯塔点光源，四组均关闭正式游戏的平面反射、体积雾和后期光束。上游 WebGL2 用 [onBeforeCompile](../tools/three/reference/harbor/gl-stride.js)实现与正式角色相同的顶点步态。正式画面和纯触摸实测见 [Beta-3](beta-3.zh-CN.md)。

渲染器各自决定剔除和批次。three.js r188 `src/renderers/WebGLRenderer.js` 在阴影前重置计数，Tide3D [scene.js](../packages/three/scene.js)统计主视图计划。第 540 步，四组可见场景均为 146 个网格、380,814 三角形，送绘行人 975 名。WebGL2 报 498,320，扣掉阴影 165,596 后主视图 332,724，Tide3D 主视图 352,724。第 735 步进入街景，提交全部 9,520 人，共 1,200,862 个场景三角形。绘制计数的差异保留在报告中。

## Windows 桌面兼容性复验

在仓库根目录运行以下命令。逻辑试验检查 1,600 步任务和存档。渲染试验每 20 步画一帧，从 80 帧中读回七张 640 × 400 的图。另行快进到第 820 步，固定镜头、输入和资源，仅将体积雾密度从 0.0022 降为 0，核对两次任务状态。RGB 平均绝对差须大于 4，且超过 10% 的像素至少一个通道相差大于 16。这个下限用于发现整幅雾效消失，跨后端对齐还需比较同一镜头的原始帧。

```powershell
npm ci --prefix tools/three/native
$env:WGPU_BACKEND = 'dx12'
node tools/three/reference/beta4-harbor-desktop.mjs logic
node tools/three/reference/beta4-harbor-desktop.mjs render
```

换用 Vulkan 时先保存 `target/beta-4/desktop`，再改用 `$env:WGPU_BACKEND = 'vulkan'` 重跑。场景雾和反射从投影后的世界坐标重建透视深度，正交相机沿观察方向计算距离。

Windows 播放器通常使用 FIFO 交换链。自动模式在 Windows 服务会话 0 直接选择 Win32 回读，避免在非交互桌面配置交换链时丢失设备。首次配置失败时，宿主在创建游戏前释放该设备，用新设备渲染并通过 Win32 回读提交窗口。设置 `TIDE_VIEW_PRESENT=surface` 可禁止回退，`blit` 可单独复验回读，`auto` 恢复默认。录制时 `TIDE_VIEW_SURFACE_REPLAY=1` 始终要求原生交换链。允许回读的窗口功能测试改用 `TIDE_VIEW_WINDOW_REPLAY=1`。回读记录标注 `presentation=win32-blit` 和 `surface=false`，不写交换链计时。它包含每帧同步拷贝，不能据此推断物理显示帧率或交换链性能。

#### Windows Adreno Vulkan 最大化和还原

[真机测试工具](harbor-windows-lab.zh-CN.md)提供本机回归、双版本快测、最多五版对照、完整回放和鼠标操作复验。

旧版在最大化后曾间歇显示黑底彩条，期间设备没有报错。上次修复（`2f14184`）在每次变窗时等待已提交的 GPU 工作并重建 surface，避免传入旧交换链。高通交互会话 1163340 的 6 次任务变窗中，上一帧提交呈现到下一帧请求图像之间耗时 92–205 ms，放大时旧画面只覆盖新客户区左上角。

[Win32 Vulkan WSI](https://docs.vulkan.org/spec/latest/chapters/VK_KHR_surface/wsi.html) 的交换链尺寸受客户区约束。winit 0.30.13 在 `windows/event_loop.rs:1397` 处理 WM_SIZE。wgpu-hal 30.0.2 在 `vulkan/swapchain/native.rs:186–228` 传递旧交换链，释放时在同文件第 389 行等待设备空闲。普通尺寸仍直接呈现到接收输入的主窗口。最大化使用一个[固定尺寸的子窗口](../packages/native-js/win32/src/drawable.rs)，保留主窗口最后一帧作为过渡背景。[这项兼容处理](../packages/native-js/src/bin/tide-view/adreno.rs)只用于 Windows Adreno Vulkan，沿用原设备、场景、FIFO 与渲染尺寸。无 RFC 偏离。

- 最多保留两套交换链。普通窗口启动时按工作区减去当前 DPI 的标题栏高度预估最大化尺寸，仅在两个方向都变大且面积不超过 2560×1440 像素时预分配。代价是启动时多一次配置，额外保留一组图像。
- 每次以实际客户区尺寸为准。严格匹配备用尺寸才切换，只在切换时等待新帧完成 GPU 工作再改变子窗口可见性。最大化尺寸与预估不符时按实测尺寸创建。普通窗口改为其他尺寸、备用目标失效或 surface 丢失时清除备用项并重建。子窗口初始化不可用时回退到上次的 surface 重建路径。
- `Prepared Adreno drawable` 表示配置新目标，`Reusing Adreno drawable` 表示切换到已配置的目标，`Replacing Adreno Vulkan surface` 表示走上次的路径。需同时检查画面和显示事件，单看退出码无法发现花屏。

已打包的 Windows 游戏目录可运行以下 PowerShell 复测。第 96 和 420 帧后最大化，第 330 和 810 帧后还原。需先选择能容纳初始窗口的桌面。每个阶段必须实际绘制过新尺寸，最后回到原尺寸。检查日志中的 `Resize probe`、目标切换记录、`Presentation: wgpu-surface` 和 GPU 名称，另查录屏中的边缘填充、黑帧及间歇彩条。回归入口不改变 TS 游戏，关闭测试终端即可清除这些进程环境变量。

```powershell
$env:WGPU_BACKEND = 'vulkan'
$env:TIDE_VIEW_PRESENT = 'surface'
$env:TIDE_VIEW_SIZE = '1280x720'
$env:TIDE_GPU_PROGRESS = '1'
$env:TIDE_FRAME_LIMIT = '900'
$env:TIDE_VIEW_RESIZE_AT = '96,330,420,810'
.\tide-view.exe .\game.js
```

Windows CI 用系统适配器检查正式播放器的原生窗口，用固定版本的 Microsoft WARP 检查离屏和 Win32 回读。软件驱动只由测试构建加载。硬件测试包在设置驱动路径之前构建。

## 桌面实测

Apple M4，10 逻辑核，24 GiB，macOS 27.2.1 arm64，Node 22.22.2，Chrome 159.0.8154.113，WebGL2 经 ANGLE Metal。每帧从运行游戏步开始计时。`step` 含玩法、HUD 和流送，CPU 到引擎提交返回，WebGL2 还含 fence 和 flush。队列时间含 CPU，分别等到 [WebGL2 fence 非阻塞轮询和 WebGPU completion](../tools/three/reference/harbor/trial.mjs)或 Metal 设备等待返回。逐帧串行等候，包含同步与事件循环开销，无法推断纯 GPU 执行时间、屏幕呈现或交互吞吐。

单位 ms。[百分位](../tools/three/reference/harbor/statistics.mjs)按原始样本升序取上整秩，街景区间为第 680–754 步。存档一列每组仅四次观测。

| 人车 | 组 | step P50 / P95 | CPU P50 / P95 | 队列 P50 / P95 / P99 / 最大 | 街景队列 P50 | 存档队列 P50 |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 2000 | A | 0.10 / 0.30 | 0.40 / 0.80 | 3.00 / 6.20 / 8.30 / 75.80 | 3.10 | 8.10 |
| 2000 | B | 0.10 / 0.30 | 0.50 / 0.90 | 3.10 / 6.60 / 9.10 / 69.80 | 3.20 | 8.60 |
| 2000 | C | 0.20 / 0.40 | 0.80 / 1.60 | 4.00 / 6.20 / 7.80 / 11.70 | 5.50 | 11.40 |
| 2000 | D | 0.19 / 0.46 | 3.48 / 4.61 | 6.22 / 8.55 / 10.70 / 34.51 | 8.10 | 11.57 |
| 5000 | A | 0.20 / 0.40 | 0.50 / 0.90 | 3.30 / 6.90 / 9.70 / 73.60 | 3.50 | 13.30 |
| 5000 | B | 0.20 / 0.40 | 0.50 / 1.00 | 3.30 / 7.00 / 9.30 / 77.60 | 4.10 | 14.10 |
| 5000 | C | 0.30 / 0.60 | 0.90 / 1.80 | 4.50 / 9.40 / 11.70 / 18.90 | 9.80 | 18.20 |
| 5000 | D | 0.26 / 0.54 | 3.61 / 4.84 | 7.07 / 12.63 / 14.72 / 37.39 | 12.76 | 18.79 |
| 8000 | A | 0.30 / 0.50 | 0.60 / 1.00 | 3.40 / 7.20 / 9.70 / 80.80 | 4.20 | 18.30 |
| 8000 | B | 0.30 / 0.50 | 0.60 / 1.20 | 3.40 / 7.10 / 9.70 / 74.00 | 4.90 | 18.00 |
| 8000 | C | 0.40 / 0.70 | 1.00 / 2.00 | 5.40 / 13.00 / 15.80 / 26.80 | 13.40 | 23.30 |
| 8000 | D | 0.31 / 0.58 | 3.70 / 5.04 | 8.02 / 16.62 / 18.75 / 34.39 | 16.85 | 28.53 |
| 10000 | A | 0.40 / 0.60 | 0.70 / 1.10 | 3.60 / 7.20 / 9.90 / 79.60 | 4.20 | 21.20 |
| 10000 | B | 0.30 / 0.50 | 0.70 / 1.20 | 3.70 / 7.70 / 10.20 / 71.90 | 5.20 | 21.40 |
| 10000 | C | 0.40 / 0.80 | 1.10 / 2.10 | 6.00 / 15.80 / 18.30 / 34.50 | 16.70 | 29.20 |
| 10000 | D | 0.35 / 0.62 | 3.82 / 5.24 | 8.51 / 18.89 / 21.61 / 36.49 | 19.23 | 33.38 |

万人档每轮最长一帧的时点如下。

- A 和 B 的八轮都在第 1,590 步首次点灯，游戏步仅 0.7–0.8 ms，CPU 到提交达 61.0–64.8 ms。C 的四轮都在第 1,000 步存档，队列完成要 24.5–34.5 ms。
- D 前两轮在第 1,000 步存档，分别为 33.38、33.91 ms。第三轮在第 538 步，游戏步 2.17 ms，CPU 25.90 ms，队列完成 36.49 ms。第四轮在第 350 步退出跟车，为 34.46 ms。高密度街景的队列中位数仍高于其他三组。
- 同档同组与优化前的图像逐字节比对，144 张图和四档存档一致，合计 368 个观察点和 95,360 个有效计时帧。D 组第 350 步退出跟车的游戏步由 54.04–56.60 降到 21.24–21.66 ms，队列完成由 70.25–71.69 降到 32.69–34.46 ms。万人档与上一次对测相比，B 的队列 P50 上升 0.20 ms，C 的 P95 上升 0.60 ms，D 的 P50 上升约 0.04 ms。下节用新旧代码交替测量分区变更的影响。四档只证明本机能跑完该负载，尚未在两台真机上找到临界通过和失败档。

## 跟车切换与重开的开销

在旧版 `c756df3` 的万人对测中，D 组四次最长帧都在第 350 步退出跟车。为定位该帧，先在同一 M4 的 QuickJS 版本用单调时钟分段记录，保持统一对测画质。四次游戏步为 54.18–55.27 ms，城区网格更新占 53.51–54.57 ms。三个近景格重建 6,478 个构件，其中写实例矩阵和颜色 24.38–24.57 ms，计算包围球 14.92–15.89 ms，地标流送调度仅 0.003–0.004 ms。分段受插桩影响，只用于定位。

- [分区流送](../packages/engine/partition-stream.js)的 `pump` 会当场完成同步加载。调小并发数无法把同步建模分摊到后续帧。three.js r188 的 `src/objects/InstancedMesh.js` 在构造时写单位矩阵，`setMatrixAt` 和 `setColorAt` 写属性，`computeBoundingSphere` 逐项读回浮点矩阵并合并变换后的球。`src/math/Sphere.js` 的 `union` 通过两个极点扩展。`src/renderers/webgl/WebGLObjects.js` 负责上传属性和响应释放。
- [近景构件](../examples/tide-harbor/details.ts)为相同宽、高、深和朝向的构件复用 three.js 生成的局部矩阵与最大缩放，按色号复用颜色。几何限定为中心在原点的单位方块和平面。写每个实例时从量化后的平移和缩放计算包围球，已包含的球跳过合并，整批完成后标记属性更新。参数变化会生成新模板。重开时丢弃模板，切换街区时仍逐格建模、释放，模板不存世界坐标或 GPU 对象。也试过直接写偏航旋转，负角度的有符号零可能与 three.js 不一致，保留了 `Object3D` 路径。

```sh
node tools/three/reference/beta4-harbor-stream.mjs --shapes
node tools/three/reference/beta4-harbor-stream.mjs --baseline c756df3
```

第一条[独立比对](../tools/three/reference/harbor/detail-check.js)覆盖 16 个街区和额外尺寸、颜色、角度，检查普通图与黑色遮挡图的 98 批、68,598 个实例，逐一核对矩阵、颜色、整批包围球和释放事件。第二条[完整帧测试](../tools/three/reference/beta4-harbor-stream.mjs)需本地保留基线提交，仅替换该提交的 `details.ts`。省略参数可单跑当前版取证。

两端均在 640×400 用正式黄昏画质、480 车和 9,520 人，保留雾、反射、阴影、HUD 和音效触发。先核对 43 处状态，人工检查每端每版 10 张图，同端前后 PNG 逐字节相同。单独交替计时四轮，顺序为旧新、新旧、旧新、新旧。每轮 708 帧，一步一帧，101–677 步的绘制数、三角形和渲染遍数逐帧一致。最初几帧及重开时 GLB 的完成时间会浮动，保留原始计数。以下单位 ms，统计从帧开始到队列完成的时间。

| 宿主和版本 | 101–677 步 P50 / P95 / P99 | 切换 160 帧 P50 / P95 / 最大 | 101–230 步稳定段 P50 / P95 | 第 678 步重开 P50 / 最大 |
| --- | ---: | ---: | ---: | ---: |
| Metal 旧 | 14.272 / 70.130 / 136.936 | 88.840 / 139.842 / 144.456 | 13.998 / 16.070 | 275.587 / 337.010 |
| Metal 新 | 14.242 / 36.435 / 60.680 | 45.148 / 63.062 / 69.151 | 13.960 / 16.257 | 186.618 / 190.115 |
| WebGPU 旧 | 11.7 / 17.0 / 22.2 | 18.1 / 23.6 / 26.7 | 11.5 / 13.7 | 86.9 / 88.3 |
| WebGPU 新 | 11.8 / 15.5 / 20.3 | 16.7 / 21.7 / 23.8 | 11.6 / 13.9 | 75.3 / 87.6 |

每轮跟车和返回共 40 次。切换时 Metal 的游戏步中位数从 72.629 降至 28.963 ms，WebGPU 从 4.2 降至 3.2 ms。前一次独立复测中，两端切换的队列中位数分别从 88.654 降到 45.653 ms、从 18.0 降到 17.2 ms。稳定段未见一致改善。上表的稳定段 P95 在 Metal 和 WebGPU 分别回退 0.187 和 0.2 ms，WebGPU 的整个活动段中位数上升 0.1 ms。重开每版仅四次，Metal 仍超过 100 ms。记录见 `target/beta-4/stream/report.json` 及同目录逐帧数据。

## 移动端 20 分钟采集

[专用包](../tools/three/reference/harbor/soak-build.mjs)沿用正式游戏的 `Game.start()`、渲染和原生事件循环。唯一的画质差异是将等比内部分辨率上限改为短边 720 并取整。保留平面反射、体积雾和后处理，HUD 仍使用输出尺寸。正式包保持 `dev.tide3d.game`，专包使用 `dev.tide3d.soak` 与独立的数据目录，包内存档互不覆盖。只在采集时阻止自动息屏。

[输入驱动](../tools/three/reference/harbor/soak.js)通过 `afterStep` 和 `input.set` 运行与桌面对测相同的操作，每 1,591 步包含一次重开和一局 1,590 步任务。每局校验全封、选车、改道、击退、街景、远处点灯失败、两次签收、库存、东岸近景、点灯胜利、音效计数和模拟进度。专包反复跨区和重新建场，重开、流送和存档造成的长间隔都计入。纯触控胜负证据来自[正式包](beta-3.zh-CN.md)，这里采集的是脚本任务。

[原生宿主](../examples/mobile/src/game_sample.rs)每次 `queue.present` 返回后读取单调时钟，以首帧为起点，连续记录 20 个至少 60 秒的窗口。每窗保留所有间隔和一次进程内存样本。iOS 另报 footprint、热状态和低电量模式。Android 采集器可读 `dumpsys battery`、`thermalservice`，缺计数器时留空。[分析工具](../tools/three/reference/harbor/soak-report.mjs)按实际间隔计算每秒提交次数、P50/P95/P99、超过 50 ms 的比例、超过 100 ms 的次数和最差分钟。**宿主提交间隔包含背压，不能用来判定显示帧率达标。** 电池读数也不能独立证明功耗。

Android [单独采集显示时间](../tools/three/reference/harbor/display.mjs)。只匹配专包的唯一 NativeActivity 图层，轮询 `dumpsys SurfaceFlinger --latency`，按 `FrameTracker` 的第二列 `actualPresentTime` 去除零值、未完成值和重复时间。相邻快照的有效历史必须重合且一致，满 20 分钟才写入 `displayTiming`。缺图层、失去重叠、时间倒序或启动过晚均保留原始诊断，不以提交时间代填。该窗口从首个可读呈现时刻起算，和提交窗口分别分段，不能逐帧相减。

iPhoneOS 专包通过[测量视图](../examples/mobile/src/ios_display.rs)把 [CAMetalLayer 子类](../examples/mobile/ios/display.m)交给 wgpu 30.0.2 的 `SurfaceTargetUnsafe::CoreAnimationLayer`。wgpu-hal 的 `metal/surface.rs::from_layer` 持有该图层，照常取用 `nextDrawable`。每份 drawable 只附加一个 `addPresentedHandler`，不额外申请缓冲或等待 GPU。在回调中按申请序号写入 `presentedTime`，取整到微秒。零值表示跳过，重复时刻只计一次，未返回的槽位用 −1 标记。第 20 个提交窗口结束后继续运行至少 2 秒，允许尾段仍有待处理回调。前 20 个窗口有缺失、时间倒序、换进程、申请数与提交数不等或有效呈现跨度不足均不计成绩。只读出时间戳，不保存画面内容。

Xcode 27.3 的 iPhoneSimulator SDK 在 `Metal/MTLDrawable.h` 中省略了以上两个接口，模拟器仅验证视图接入，呈现时间留空。用同一段图层实现另做 macOS 短测，150 次申请中有 149 个正值、1 个跳过、0 个待处理、0 个倒序。该探针只验证回调和排序，不能代表 iPhone 的呈现表现。正式交互包仍使用 wgpu 默认窗口，TS 游戏代码没有增加平台分支。

每约 10 秒及每次胜利另写游戏进度。用启动时间对齐首帧和游戏记录，统计 20 个提交窗口内完整的胜局。游戏时钟从首条进度到末条进度另取至少 20 分钟，报告墙钟频率、相对 60 Hz 的步数差和相对宿主限幅时钟的步数差。[固定步](../packages/engine/scheduler.js)每次最多补 6 步。不能把提交次数当成模拟步数。校验拒绝包版本、设备类别、进程、尺寸、次数或时间不符，任何漏窗、后台中断、外部触摸、闲置、缺少胜局和错误收据都会使采集无效。

### 命令

```sh
node --test tools/three/reference/harbor-*.test.mjs tools/compare/devices.test.mjs tools/three/native/game-device.test.mjs
node tools/compare/devices.mjs list

# 编译两种真机包，均不安装
node tools/three/reference/beta4-harbor-mobile.mjs build ios
node tools/three/reference/beta4-harbor-mobile.mjs build android
TIDE_GAME_SAMPLE=1 node tools/three/native/game.mjs build examples/tide-harbor/main.ts --platform ios --device
TIDE_GAME_SAMPLE=1 node tools/three/native/game.mjs build examples/tide-harbor/main.ts --platform android --device

# 已启动的横屏模拟器，依次安装并运行专包
SIM="$SIM" node tools/three/reference/beta4-harbor-mobile.mjs run ios --simulator
ANDROID_SERIAL="$ANDROID_SERIAL" node tools/three/reference/beta4-harbor-mobile.mjs run android --simulator

# 真机专包签名安装后，先开采集器，看到 Ready 再启动对应应用
node tools/three/reference/beta4-harbor-mobile.mjs collect ios --device "$IOS_ID" --wait
node tools/three/reference/beta4-harbor-mobile.mjs collect android --device "$ANDROID_ID" --wait

# 若应用已运行，SINCE 为该次启动前的 Unix 毫秒值
node tools/three/reference/beta4-harbor-mobile.mjs collect ios --device "$IOS_ID" --since "$SINCE"
node tools/three/reference/beta4-harbor-mobile.mjs collect android --device "$ANDROID_ID" --since "$SINCE"

# 从上面两个报告目录复核原始记录。仅两份模拟器报告配对时追加 --simulator
node tools/three/reference/beta4-harbor-mobile.mjs check "$IOS_DIR" "$ANDROID_DIR"
```

`--device` 采集只读取匹配设备上的专包。iOS 需开发签名、设备配对与可读取应用容器的开发环境。Android 需授权 ADB，APK 使用开发签名，内含 release Rust 库。先校准设备和采集电脑的系统时间。`--wait` 读取上一次启动编号，最多等待两分钟，只接受采集开始后的新进程。Android 图层注册可能晚于第一次宿主提交，首次拿到有效历史前最多尝试 8 次。一旦采样开始，断档就判显示记录不完整。若用 `--since`，在每台设备启动前分别用 `node -p 'Date.now()'` 取得 `SINCE`。Android 环形缓冲保留的时间很短，过晚启动采集器无法恢复完整的显示记录。

报告目录为 `target/beta-4/mobile/<平台>-<类别>/<启动毫秒>/`。保留 `game-minute-1.json` 到 `game-minute-20.json`、`progress.json`、`external.json` 和 `report.json`。两种物理设备及 Android 模拟器另存 `display.json` 或 `display-partial.json`。iOS 设备端的 `game-display-probe.json` 仅含启动诊断，采集器只接受本次启动生成的 `game-display.json`。

[双端复核](../tools/three/reference/harbor/soak-check.mjs)使用本地入口重新计算包摘要，从原始文件重算提交、游戏时钟和可用的显示统计，核对报告及设备类别。默认模式要求两台真机各有 20 分钟完整呈现数据。使用 `--simulator` 时只复核虚拟设备，允许没有呈现记录的宿主保留空值。命令退出成功只说明记录完整且相符。按[工程计划](engine-plan.zh-CN.md)单列 `mediumDisplay`，短边 720 的实际显示均值须至少 29.5 次/秒，P95 不超过 35 ms，超过 50 ms 的比例不超过 1%，无超过 100 ms 的停顿。任一项不达标则为 `false`，缺少完整的呈现记录则为空。该命令不验收高档画质、扬声器、外部试玩或功耗。

### 设备包核对

已构建 iPhoneOS arm64 和 Android arm64 的两种包。按包分别核对两端 `game.js`、three.js 许可和五份外置资源，脚本与资源摘要一致。正式游戏脚本见 [Beta-3 交互复验](beta-3.zh-CN.md)，长测脚本 SHA-256 为 `d1f7ab0dee4ab2c677c4428731521c9febcc8b1c1ddab8d3382ff4cae22d9e6e`。两个 APK 通过 v2/v3 签名和 16 KiB 对齐检查，两个 iOS 包使用 iPhoneOS SDK，最低 iOS 15.0，尚无开发签名。
