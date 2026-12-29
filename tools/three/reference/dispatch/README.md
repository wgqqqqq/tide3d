# 夜港 · 双厂争一船回放

按[宿主说明](../../native/README.md#开始)准备 Node、three.js、WebGPU，再准备 Playwright、Chromium 和可见的 macOS 桌面。测试用独立浏览器目录和临时存档，不读写[手动试玩](../../../../examples/nightport-dispatch/README.md)的进度。

```sh
node tools/three/build.mjs
cargo build --release --locked -p tide3d-js --bin tide-view
node --test tools/three/reference/logistics.test.mjs
node tools/three/reference/dispatch/run.mjs both both
node tools/three/reference/dispatch/verify.mjs
```

`run.mjs` 的两个参数分别为平台（`web`、`macos`、`both`）和首选厂（`yard`、`mill`、`both`），默认都为 `both`。保持原生窗口可见，避免阻塞实际 Metal 表面采集。`verify.mjs` 在两个平台和两条路线都跑完后执行。

- 100 名工人和一艘船。第 30 步按 A 或 D，两厂在暴雨期间同时排队。241 步出航，332 步切到另一厂，验证途中改优先级不改派。412 步原地呈现两次，仅将同一盏聚光灯强度置零一次。主场景绘制后记录 GPU 蒙皮和贴图加载状态。
- 419 步按 F 离港，427 步按 P，销毁进程。新进程使用同一份存档，从 428 步继续，检查货物、船期、余额和偏好。482 步观察离区交货与换岗。回港后 550 步恢复初始偏好，723 步检查地图。
- 1260 步首班结束，预期 A 路线生产 9 艘船体和 6 块电池，余额 224 CR，履约。D 路线生产 3 艘船体和 18 块电池，余额 188 CR，未履约。第 5 单仍在途，已支付共 10 CR 运费。1280 步按 R 重开。逐个观测点核对库存、消耗、交付、用工、订单和资金。
- 每个阶段的 1280×800 PNG、`result.json` 和原生表面耗时记录位于 `target/dispatch/<yard|mill>/<web|macos>/`。四场共 56 张截图。`target/dispatch/summary.json` 记录 28 对平台画面差异（`images`）和每个平台开关灯差异（`spotLight`）。`pixelsOver2` 按任一 RGB 通道绝对差超过 2 计数，`mae` 为 RGB 平均绝对差，保留四位小数。脚本要求每条路线的双端观测状态完全一致，且控制光源能改变至少 101 个像素。像素差异用于检查画面，不作为平台颜色完全相同的承诺。
- 测试构建通过单独的 `probe.js` 注入按键、时钟和采样，不写入生产数据。`playable` 是正常游戏脚本哈希，`buildId` 是对应回放构建哈希。每帧最多推进 6 个固定步并在截图时暂停，不用于测量实时帧率。
