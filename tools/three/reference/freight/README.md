# 夜港航运对照

在 macOS 的项目根目录运行。需要 [Web 与原生工具链](../../native/README.md)、同级 `../three.js` 中的 r188 提交、Playwright 和本机 Chrome。可以通过 `THREE_DIR` 和 `PLAYWRIGHT_PATH` 指定路径。使用独立目录以免混入其他版本的回放。

```sh
npm ci --prefix tools/three/native
F=tools/three/reference/freight
npm ci --prefix "$F"
node tools/three/build.mjs
cargo build --release --locked -p tide3d-js --bin tide-view --bin tide-js
node --test tools/three/reference/{traffic,freighters}.test.mjs
node --experimental-strip-types --test examples/nightport/operations.test.mjs
export FREIGHT_OUT="$(mktemp -d)"
node "$F/run.mjs" voyage all 48 1
node "$F/run.mjs" load all 0,48,384,768,1024,1152,1280,1536,3072 1
node "$F/run.mjs" load all 1024,1280 2
node "$F/run.mjs" soak all 384,1280 1
node "$F/report.mjs" 1
node "$F/play.mjs"
python3 -m http.server 47858 --bind 127.0.0.1 --directory "$FREIGHT_OUT/report"
```

打开 <http://127.0.0.1:47858/>。原生发行包可直接运行 `TIDE_SAVE_DIR="$FREIGHT_OUT/saves" target/release/tide-view "$FREIGHT_OUT/report/nightport/game.js"`。将 `nightport` 改为 `fleet` 试玩 1,280 艘。独立对照使用 `@dimforge/rapier3d-compat`（Apache-2.0），三个 Web 入口及原生应用均使用 three.js r188 的部分或全部代码（MIT）。

## 调用方式

`run.mjs 模式 组别 数量 轮次`。四组依次为 `vanilla`、`sdk`、`web` 和 `macos`。传 `all` 串行执行全部四组。可用逗号分隔组别或数量。每个新档必须包含第 1 轮的 `vanilla` 作为图像及状态基准。保留各次结果时使用新的数字轮次。`report.mjs` 的参数只选择 48 艘的经营回放轮次。短测和长测会汇总目录内的全部数字轮次。请保持原生窗口可见，避免并行运行其他图形测试。

- `voyage` 通过正常键盘绑定接合同、改道、破障、升级、离港、回港、保存。关闭进程后用原来的隔离目录重新启动，再清档重开。经济断言按默认 48 艘设计。
- `load` 在第 4 步切换俯瞰，21 步前进，36 步封航，76 步破障。第 101 步回调开始计时，第 281 步回调结束计时并绘制截图。0 艘是静态基准，大船队可单独运行 `node "$F/run.mjs" load vanilla,sdk,web 8192,32768,65536 1`。
- `soak` 沿用上述起点，追加两次往返，第 1901 步回调结束计时。包含两次自动保存，适合观察调度停顿、出入区和持久化。长测不用于反推未测档位。
- 原始数据在 `模式/数量/轮次/组别/result.json`。`states.hero.frames` 每行依次为回调间隔、前次更新和绘制耗时（毫秒）、活跃数、移动数、受前船约束数、主相机视锥数、两相机并集、累计交货、累计分流、进度校验值、累计加载格数。原生额外保存 Metal 读回与 surface 状态。测量代码只注入测试包。

`report.mjs` 对照每帧的交通、视锥、交付、校验和、区块计数，以及末帧镜头、账本与场景状态。两种护栏扫掠的浮点误差允许 0.1 毫米。RGB 比较在回放后单独进行。完整结果和逐档复现范围见[本轮报告](../../../../docs/alpha-2-freight.zh-CN.md)。
