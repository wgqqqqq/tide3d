# 从落霞湾到七号分拣仓

[第二十五轮计划](engine-plan.zh-CN.md#alpha-2-第二十五轮--从落霞湾到自动化仓库) · [赛车操作](../examples/solara/README.md) · [仓库操作](../examples/warehouse/README.md) · [移动 API](../packages/engine/FLOW.md)

**这次验证了一个可复用的能力。** 路边施工和仓库检修都可以用同一个沿线移动系统处理。五辆对手车和一百台运输机器人复用 Rust 决策，各自为车流定义场地、初始队列和封道时机。赛车计圈、氮气和玩家碰撞留在赛车里，取件、交付和班次留在仓库里。

```sh
cargo tide play examples/solara/main.ts --platform desktop
cargo tide play examples/warehouse/main.ts --platform web
```

交换 `desktop` 和 `web` 即可换平台。赛车按 Enter 发车，A/D 转向，S 刹车，空格加速。C 接管封道，R 重来。仓库按 Enter 派单，空格检修或放行，C 跟拍，B 切换 6 台或 100 台，R 重置。

![日落飞驰在 Web 上的车流与封道对照](solara-compare.png)

## 一套接口用了两次

| 工作 | 实现与边界 |
| --- | --- |
| 空间与路径 | [Route](../packages/engine/ROUTE.md) 等弧长采样 three.js 曲线。道路、坡段、路障、车位和跟拍相机共用一个坐标系。最近点查线段，已知里程直接取样 |
| 自主移动 | [Rust Flow](../crates/tide3d-world/src/flow.rs) 每秒 60 步，按环线里程与 ID 排序，索引两道前后车，变道期间同时占用两道。约束沿队列传播，支持一个不跨接缝的动态限行区 |
| 模拟与渲染 | [Rust 批量接口](../packages/three/src/flow.rs) 同时供 Wasm 和 QuickJS 调用。`step` 只推进一次，`observe` 更换读回范围，`sync` 在 Rust 投影矩阵。仓库底盘与车灯复用矩阵。赛车用独立车模保留侧倾、刹车灯和特效 |
| 程序化构建 | `route.each` 布置道路设施和库区标线，`followRoute` 跟随赛车。仓库用框架几何生成货架、纸箱、分拣臂。两份作品均无需外部美术素材 |

原有 Traffic 和《夜港》保留。Flow 的状态由 Rust 单独持有，TS 端的可见对象只是快照。下例使用已有闭合曲线 `route` 和实例网格 `bots`。

```ts
const flow = new Flow({
  length: route.length,
  zone: { start: 14, end: 22, side: 1 },
  agents: [{ s: 9, side: 1, cruise: 3 }, { s: 2, side: 1, cruise: 5 }],
});
game.onTick(() => {
  flow.step(maintenance);
  flow.sync(bots, route);
});
```

## 游戏结果

- **《日落飞驰》**　五辆对手加一名玩家，两圈，每圈 1,410.32 米。回放控制脚本只根据遥测选择键盘输入。四组都在比赛第 2,864 步夺冠，模拟用时 47.73 秒，0 碰撞、8 个加速垫。对手之间 14 次纵向次序交换、8 次变道。另一段回放延迟油门，在第 376 步观察到玩家第六、4 个对手受阻，510 步放行，614 步五车都已前进。第三段故意撞路障，手动开关右道。
- **《七号分拣仓》**　临时封道下 6 台在第 553 步交付 4 箱，100 台在第 651 步交付 16 箱，结算时在途为零。完成、切换规模、跟拍和重置都纳入回放。百车在相同约 69 米的环线上按 45% 尺寸运行，车间距与目标数也不同。分拣臂是演示动画，交付依据过站计数。
- **拥堵边界**　另测 100 台持续封闭右道 1,350 步。解除前 50 台停住，93 台受阻，原在检修段的 6 台仍未驶离，整段测试未发生变道。解除后余下的 360 步，每台至少前进 14.77 米。另一道可以持续出库，完成订单无法证明封闭区已清空。
- **碰撞边界**　玩家与车队碰撞只影响玩家，AI 不响应玩家。沿线模型适合有明确流向的双道环线，不涵盖交叉路口、自由寻路或完整车辆动力学。

![七号分拣仓的百车检修，macOS WKWebView 和 Metal 对照](warehouse-compare.png)

### 专项检查

[发车测试](../tools/three/reference/mobility/grid.mjs) 把五个巡航速度分配到固定车位，枚举 120 种排列，各运行 4,500 步，210 步封闭右道 200 至 284 米，510 步开放。无玩家参与。600 辆次全部完成两圈，872 次超越、637 次变道，放行后两秒最小进度 37.57 米。原始发车顺序没有发生超越，所以比赛改用快车在后的倒序发车。

单看中心线距离会漏掉弯道问题。以 4.5 米的间距试跑，沿线近距判定全部通过，但 6 种排列出现车身包围盒投影重叠。赛车配置改为 5.75 米后，120 种排列的近距、投影重叠和封道闯入均为 0。模拟与行驶姿态共用实际车身和刹车灯几何。[分拣仓测试](../examples/warehouse/dispatch.test.mjs) 同样检查两种规模下全程开放、临时封道与全程封道的车辆投影、订单守恒和结算。这两项都只测固定步瞬间，不含连续碰撞、货箱和建筑物。

[独立 JS 内核](../tools/three/reference/mobility/js-kernel.js) 与 Rust/Wasm 在 Node 对跑 543,920 步，逐步比较全量数据，并用 11,607 次窗口查询与对应完整结果比对。覆盖全部赛车排列和仓库 6、100、1,000 台以及持续封道。千台用十倍长环线维持密度，只跑逻辑。

## 同场景四组对照

[构建工具](../tools/three/reference/mobility/build.mjs) 为原版 three.js r188 替换模块导入，使用独立 JS 移动、路径、Canvas 2D 界面和 Web Audio 宿主。原版不加载 Tide3D，游戏脚本、镜头、美术和输入策略共用。Tide3D Web 与 macOS 的普通游戏 JS 哈希相同，运行时分别使用 Wasm 和原生 Rust。原版 Web 和 WKWebView 也共用游戏 JS。

按源文件物理行数统计，赛车从 `17b463e` 的 1,672 行 TS 变为 1,817 行，净增 145 行，仓库 804 行。两个游戏分别跨端修改 0 行。纯 three.js 一侧额外共享 671 行 JS，其中移动内核 265 行，接口适配 149 行，宿主 257 行。Tide3D 也新增了 Rust、绑定和 SDK。复用减轻了第二个游戏的集成工作，本轮没有独立作者对照，不能从上述行数推导开发时间减半。

### 画面和采样

Apple M4，macOS，Chrome 159，1280 × 800。赛车每组 15 个检查点，仓库每组 12 个，共 108 张实拍。比对逐段输入、步号、玩法统计、每个移动对象的读数和相机位置、四元数、视场角。数值容差小于 10⁻⁶。画面检查覆盖尺寸、中央区域亮度变化和重复帧。RGB MAE 以每张图每通道 0 到 255 的绝对差取平均，再对节点等权平均。画面差异主要可见于 HUD 数字字形、物体边缘和阴影。误差只作描述，不代表玩家的主观画质评分。

| 平均 RGB 误差 ↓ | Web 两引擎 | macOS 两引擎 | Tide3D Web 和 Metal |
| --- | ---: | ---: | ---: |
| 日落飞驰 | 2.66 | 2.30 | 0.23 |
| 七号分拣仓 | 3.29 | 2.64 | 0.00 |

| 游戏 | 平台与宿主 | 模拟步均值 ms | 渲染调用均值 ms | 回调均值 / P95 ms |
| --- | --- | ---: | ---: | ---: |
| 赛车 | Chrome · three.js WebGL 2 | 0.52 | 0.46 | 16.66 / 17.40 |
| 赛车 | Chrome · Tide3D WebGPU | 0.71 | 1.02 | 16.66 / 17.50 |
| 赛车 | macOS · three.js WKWebView | 0.82 | 0.63 | 16.68 / 18.00 |
| 赛车 | macOS · Tide3D QuickJS + Metal | 1.64 | 1.43 | 8.34 / 9.09 |
| 仓库 | Chrome · three.js WebGL 2 | 0.29 | 0.71 | 16.66 / 17.50 |
| 仓库 | Chrome · Tide3D WebGPU | 0.26 | 0.88 | 16.66 / 17.40 |
| 仓库 | macOS · three.js WKWebView | 0.33 | 0.87 | 16.68 / 18.00 |
| 仓库 | macOS · Tide3D QuickJS + Metal | 0.49 | 1.46 | 8.34 / 8.88 |

小规模赛车的两项 CPU 观测值在原版都更低。百车仓库里，Web 模拟步接近，Tide3D 的渲染调用用时更长。原生版同样没有显示整局性能优势。

[固定步回放](../tools/three/reference/mobility/probe.js) 在游戏入口追加采样，替换动画循环。完整回放会加速推进。计时阶段每个回调推进一步并画一帧，预热后取 90 个间隔，此间不截图。赛车截取开赛至封道前的一段，仓库取百车检修期间。模拟列含输入、玩法、界面和场景更新，渲染调用列含 CPU 提交，不等待 GPU 完成。WKWebView 计时精度较粗，回调节奏还会受显示同步影响。不能用回调频率推断 Metal 比浏览器快一倍。

回放期间曾有一次 WKWebView 的转向轨迹与其他组分叉，最终落到第六名，被验收拒绝。未确定最初触发因素。现只对带采样的浏览器包隔离外部输入和失焦事件，并逐步核对左右转向是否正确消费。普通试玩包保留正常输入和失焦行为。

[普通包操作回归](../tools/three/reference/mobility/keyboard.mjs) 使用 Chrome 的正常游戏时钟和 Playwright 键盘事件。赛车两个版本各 11 个节点，包括发车、暂停、恢复、封道、刹停、在车队前进时重新起步、开放和重开。Tide3D 仓库读取画面上的计数和信号，在两种规模下各完成一次派单、封道、放行和交付，共 14 张图。普通包和固定步回放的按键时机不同。macOS 另做四个普通启动器的启动检查。完整两圈及四组间的逐项比较依赖固定步回放，未做真人手感、声效或输入延迟验收。

### 读回成本

Node 22.22.2，V8，模拟加全量 Float64 数据输出。预热 240 步，60 批，每批 20 次，取每批单步均值的中位数。未计对象转换、实例矩阵、绘制和输入。

| 主体数 | JS | Rust/Wasm | 全量状态 |
| ---: | ---: | ---: | ---: |
| 6 | 0.50 µs | 0.45 µs | 328 B |
| 100 | 5.44 µs | 3.20 µs | 4,840 B |
| 1,000 | 55.72 µs | 29.40 µs | 48,040 B |

千主体只读 10% 路段，状态包平均降至 4,840 字节。只取统计为 40 字节。窗口按里程筛选，仍需遍历主体。调用 `sync` 另付每个可见实例 64 字节的矩阵传输，并复制到实例缓冲。两个游戏当前都取全量状态。现阶段没有实现模拟到 GPU 的零拷贝。

### 复跑

按[宿主准备](../tools/three/native/README.md)和[浏览器说明](compare.md)准备 three.js r188、Node 22.22、Rust、Chrome 和 Playwright。全套使用 Apple Silicon Mac、macOS 14 以上、Xcode 和可见桌面。只跑 Web 可用 `node tools/three/reference/mobility/run.mjs three web`。完整对照页依赖四组结果。

```sh
set -e
npm ci --prefix tools/three/native
npm ci --prefix tools/campus
node tools/three/build.mjs
npm install --prefix target/tide3d-three --ignore-scripts
cargo build --locked --release -p tide3d-js --bin tide-view --bin tide-agent
mkdir -p target/rift-wk target/mobility
xcrun clang -O2 -fobjc-arc -mmacosx-version-min=14.0 -framework Cocoa -framework WebKit tools/three/reference/polar/WebKit.m -o target/rift-wk/Rift-WebKit
cargo test --locked -p tide3d-world --lib
cargo test --locked -p tide3d-js flow_window_and_instance_transforms
npm test --prefix packages/engine
node --test examples/warehouse/dispatch.test.mjs
p=tools/three/reference/mobility
node "$p/grid.mjs" >target/mobility/grid.json
node "$p/parity.mjs"
node "$p/run.mjs"
node "$p/verify.mjs"
node "$p/keyboard.mjs"
node "$p/publish.mjs"
python3 -m http.server 47865 --bind 127.0.0.1 --directory target/mobility/site
```

在 [本机对照页](http://127.0.0.1:47865/) 切换游戏、平台和节点。所有试玩按钮都打开普通 Web 包。此轮另通过 45 项 Rust 世界测试、1 项 QuickJS 绑定测试、261 项 SDK 测试和 2 项仓库专项测试。原始输出位于 `target/mobility`。`grid.json` 为发车审计，`kernel.json` 为两种内核对跑，`summary.json` 为宿主与图像统计。每组的 `result.json` 和 PNG 可回查。验证会拒绝游戏包、采样包或已记录本地运行时指纹不匹配的旧结果。

## 下一步建议

先验证玩家主动切入车队时的让行，以及检修前按容量逐步清空指定区域。两者都有清楚的失败条件。等出现第三种路径需求再决定是否抽象路网、路口预约和多段限行。暂缓 `game.race()`、整车动力学和大规模城市扩建。
