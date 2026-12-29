# 生产与物流验收

在仓库根目录按[宿主说明](../../native/README.md#开始)准备 three.js 和 Node 依赖。需要 Playwright、支持 WebGPU 的 Chromium 浏览器与可见的 macOS 桌面。原生回放检测实际 Metal 表面，完全遮住窗口会暂停测试。

```sh
node tools/three/build.mjs
cargo build --release --locked -p tide3d-js --bin tide-view
node --test tools/three/reference/settlement.test.mjs
node tools/three/reference/settlement/run.mjs nightport-storm 100
node tools/three/reference/settlement/run.mjs nightport-storm 100 both wait
node tools/three/reference/settlement/run.mjs outpost 100
node tools/three/reference/settlement/run.mjs nightport-storm 1000
node tools/three/reference/settlement/run.mjs nightport-storm 10000
node tools/three/reference/settlement/verify.mjs
```

按需选择场景和档位，第三个参数可以是 `web`、`macos` 或默认 `both`。最后的 verify 汇总完整五组，要求配对的脚本哈希、所有观测状态和连续推进的 Rust/Wasm 结果一致。等待路线只去掉雇佣输入并延长观察。保存位置在第 484 步，重启读取第 485 步。使用独立的临时浏览器配置和原生目录，不接触试玩档。每次呈现最多推进 6 个固定步，截图时会暂停，不从该回放推算实时帧率。

原始观测保存在 `target/settlement/<sample>/<population>/[wait/]<platform>`，包含 PNG、result.json 和原生分段耗时。`summary.json` 中的 ledger 结果取第 1210 步，首次复工时间由无中断对照逐步得出。Web 的 RSS 是检查结束时最大的一个渲染进程，原生端为进程峰值，两者统计口径不同。原生分段耗时不含截图回读，不能替代 GPU 计时。

```sh
node tools/three/reference/settlement/play.mjs
python3 -m http.server 47859 --bind 127.0.0.1 --directory target/settlement/play
```

打开 [试玩页](http://127.0.0.1:47859/)。如果已运行两例的 100 人 Web 回放，试玩页会带实机截图。生产包省略测量脚本和输入注入，Web 和 macOS 可加载相同的 game.js。
