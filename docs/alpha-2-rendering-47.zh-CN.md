# Alpha-2 第四十七轮 · 场景切换与原生执行

[研发计划](engine-plan.zh-CN.md) · [看板](rendering-47/LUMEN-comparison.png) · [逐路汇总](rendering-47/summary.json) · [CSV](rendering-47/LUMEN.csv) · [复跑](../tools/compare/lumen/README.md)

**《虹彩之结》重返首帧中位数在 WebGPU 上缩短 65%，在 Metal 上缩短 60%。** 两条路径都复用了 HDR 环境、透射附件和已创建的光栅管线。原版 three.js 的重返耗时依然更低。全量更新 5,000 个实例时，QuickJS 中的应用计算仍占据原生帧的大部分提交时间。

## 一份场景代码，三种执行路径

Apple M4、macOS 27.2.1、1920 × 1080、单采样。Chrome 的 WebGL 2 跑 three.js r188，WebGPU 跑 Tide3D Wasm，原生运行 QuickJS + Rust + Metal。使用无头浏览器或离屏纹理，不创建可见窗口。不推断手机帧率、续航和实际显示器呈现效果。

引擎提交 `cd84694`，冻结工作量与测量入口 `cf2c2d0`，基线 `203f4ff`。原有 [LUMEN 三幕](../examples/lumen/reel.js)改动 0 行。独立的[风鳞](../examples/kinetic/README.md)使用 50 个批次、11 种标准 PBR、5,000 个动态实例，共 30,000 个三角形。每帧调用 5,000 次 `setMatrixAt`，三个宿主共享脚本和时钟，跨端业务改动 0 行。基线程序也运行同一份新场景。引擎内部不读取场景名或业务 ID。

## 进入场景要等多久

[逐次记录](rendering-47/visits.json) · [首访与重返汇总](rendering-47/switch.json)

从不同幕开始，每幕连续绘制 16 帧，四幕一圈，共四圈。轮换起点跑四轮，正反交替宿主顺序。每次使用新页面或原生进程。每幕首次进入 4 次、重返 12 次。以每帧开始到等待队列完成计时，包含脚本、同步、编码、驱动和等待，排除启动、读回与日志序列化。没有清空驱动缓存。首次进入有时会复用前一幕的设备对象，不能当作冷启动。16.67 ms 只作 60 Hz 的预算参考。

| 场景 | three.js 重返 ms | WebGPU 旧 → 新 ms | Metal 旧 → 新 ms | Metal 超预算次数 旧 → 新 |
| --- | ---: | ---: | ---: | ---: |
| 日冕之海 | 8.07 | 7.91 → 8.36 | 12.35 → 13.05 | 4 → 6 |
| 霓虹跃迁 | 2.03 | 2.36 → 2.35 | 2.17 → 2.57 | 0 → 0 |
| 虹彩之结 | 4.145 | 23.04 → 7.97 | 20.68 → 8.26 | 9 → 1 |
| 风鳞 | 2.19 | 5.32 → 5.82 | 13.80 → 17.89 | 5 → 7 |

虹彩的 WebGPU 超预算从 12 次降至 0 次。首次进入仍有代价，原版、WebGPU 和 Metal 的首次进入中位数分别为 53.78、88.18、40.55 ms。WebGPU 旧版为 62.16 ms。延迟创建会把部分成本移到首次使用，负载也在变化，不能把差值全部归因于管线创建。其余场景的首帧没有普遍改善。

## 哪些工作消失了

1. **环境光**。视图解绑时立即换为空探针。原图、GGX 预过滤、模糊背景与透射全景归 Rust 管理，最多 3 项、48 MiB 逻辑纹素。单个必须显示的超额探针只在绑定时例外。纹理版本、PMREM 版本、图像或采样语义变化会失效，释放或清场后旧句柄不能重用。[JS 版本检查](../packages/three/scene-lights.js) · [Rust 缓存](../src/environment.rs)
2. **管线**。按实际的色彩、捕获和阴影绘制请求创建，总驻留上限 128 条，淘汰最久未使用项。实例可见性计算核按首次派发创建，最多 6 条。统计为 wgpu 管线创建请求，无法直接观察驱动内部编译。超出上限的变体循环可能再次创建。[计数范围](pipeline.md) · [复用策略](../src/driven/raster/pipelines.rs)
3. **透射**。空窗期停止捕获与 mip 滤波。最多暂存一套不超过 64 MiB 逻辑纹素的附件，超过 60 次无透射绘制后释放。尺寸、格式、采样数、捕获布局不兼容时替换。重返复用存储，重新绘制当帧颜色和深度。上述预算独立，不含 CPU 副本、在途帧及驱动开销。[附件寿命](../src/driven/raster/residency.rs) · [像素回归](../tests/three_shadows.rs)

每个新原生进程的四圈里，环境纹理共写入 1 次（3,145,728 字节），GGX 过滤 1 次，切回命中 3 次。首圈后光栅和实例计算管线新增均为 0，透射附件只分配过一套。WebGPU 每次重返逻辑传输从 3,705,244 降到 2,656,668 字节，减少一张 512 × 256 的 RGBA16F 图。Metal 每次重返仍传输 2,656,680 字节，记录到 3 次几何上传。环境复用没有覆盖网格生命周期。

## 动态实例与 Rust 的适用范围

风鳞每帧变换都变化。计时探针放在游戏更新入口和最外层 `render` 调用之间，包含相机和状态写入。每次重返后的 15 帧先取中位，再跨 12 次重返取中位。原版为 0.245 ms，WebGPU 为 0.265 ms，QuickJS 为 8.795 ms。同期原生完整提交为 10.46 ms，串行完成为 15.74 ms。脚本已占到主要时间。原生记录的实际绘制路径为 Direct。

[独立 Rust 实验](rendering-47/transform.json)只生成同一组矩阵。复用连续数组，预热 16 次，测 120 次，中位数 0.141 ms，P95 为 0.274 ms。在 0、1.25、3.75 秒逐项核对 15,000 个矩阵，240,000 个 f32 值一致。此实验没有更新 JS 对象，也未提交 GPU 工作，无法推出整帧加速比。正式三路样例继续使用相同的 JS 更新逻辑。

## 稳态、定频与全机能耗

![四个场景、三条路径的稳态与重返实测](rendering-47/LUMEN-comparison.png)

| 场景 | 路径 | 串行 FPS | P99 ms | 60 Hz 档 FPS | GPU W | mJ/帧 | RGB MAE / 255 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 日冕之海 | three.js | 123.6 | 11.74 | 60.04 | 2.56 | 42.8 | 参考 |
| 日冕之海 | WebGPU | 118.7 | 10.62 | 60.12 | 4.60 | 76.6 | 0.0806 |
| 日冕之海 | Metal | 102.3 | 33.90 | 57.66 | 4.08 | 70.9 | 0.0806 |
| 霓虹跃迁 | three.js | 375.7 | 6.21 | 60.15 | 0.77 | 12.8 | 参考 |
| 霓虹跃迁 | WebGPU | 349.8 | 6.63 | 60.12 | 1.08 | 18.0 | 0.0807 |
| 霓虹跃迁 | Metal | 217.6 | 15.00 | 58.44 | 0.76 | 13.1 | 0.0807 |
| 虹彩之结 | three.js | 204.3 | 7.28 | 60.09 | 0.93 | 15.6 | 参考 |
| 虹彩之结 | WebGPU | 172.6 | 10.26 | 60.10 | 2.07 | 34.6 | 0.0237 |
| 虹彩之结 | Metal | 160.7 | 11.99 | 59.23 | 1.49 | 25.2 | 0.0237 |
| 风鳞 | three.js | 329.4 | 8.48 | 60.16 | 0.84 | 14.1 | 参考 |
| 风鳞 | WebGPU | 165.1 | 10.07 | 60.11 | 1.45 | 24.2 | 0.0014 |
| 风鳞 | Metal | 38.5 | 78.48 | 48.21 | 0.72 | 15.0 | 0.0014 |

先预热 48 帧。串行 FPS 和 P99 逐帧等待队列完成，单独统计 480 帧。定频两轮各 480 帧，最多两帧在途，使用浏览器动画回调或原生 60 Hz 定时。两类测试都包含宿主开销。

[能耗原始窗口](rendering-47/energy.json)记录 IOReport GPU Energy 差分、采样时长、前后空闲与系统 CPU 忙碌率。24 个定频窗口中有 23 个达到或超过 83%。同机并发任务变化明显，尤其影响串行测试和 CPU 密集型场景。数值是全机 GPU 的实测均值，没有扣背景，不能判定应用独占能耗或手机续航。耗时拉长或 CPU 限制吞吐也可能降低平均 GPU 功率。

### 再次轮换场景

在能耗采样结束后再执行相同顺序与计时逻辑，额外记录测量期全机 CPU 忙碌率。保留两次完整运行，主看板采用第一次。[复测汇总](rendering-47/switch-repeat.json) · [复测记录](rendering-47/visits-repeat.json)

| 场景 | three.js 重返 ms | WebGPU 旧 → 新 ms | Metal 旧 → 新 ms | Metal 超预算次数 旧 → 新 |
| --- | ---: | ---: | ---: | ---: |
| 日冕之海 | 8.01 | 8.90 → 8.48 | 16.84 → 17.39 | 7 → 6 |
| 霓虹跃迁 | 2.19 | 2.54 → 2.58 | 3.26 → 3.87 | 0 → 1 |
| 虹彩之结 | 4.69 | 28.29 → 8.74 | 32.10 → 9.96 | 12 → 2 |
| 风鳞 | 2.62 | 7.65 → 6.87 | 25.82 → 22.29 | 12 → 9 |

复测的全机 CPU 忙碌率为 89% 至 100%。首次使用有明显离群值，原版虹彩在一次进入时也达到约 1.15 秒。两次测量中，虹彩重返都减少了重复工作与超时。风鳞、日冕的前后排序或超预算次数随负载变化，不足以认定稳定改善。

风鳞的 Metal 定频两次分别完成 41.39 和 57.73 FPS。原版与 WebGPU 两轮都接近 60 FPS。Metal 的低平均 GPU 功率伴随较少的完成帧，按每帧换算仍高于原版。下一步优先验证跨场景的版本化网格复用、通用批量变换与 Rust 直接写实例流，保持 JS 对照，不给具体作品添加内核捷径。

## 画质和验证边界

[同帧比较](rendering-47/parity.json)覆盖四个场景、三个时间点和两条 Tide3D 路径。24 次同宿主新旧版本比较的 RGB 差异像素均为 0。每幕指定视角额外经过其他三幕再切回来，8 次重返首帧与单独绘制的对照也均为 0。对照原版 three.js 的 24 次抽样中，最大 RGB MAE 为 0.0872 / 255。结论限于上述镜头。离线看板在无头 Chrome 核对了四个场景、两条实时浏览器路径、12 张全分辨率图片、滑动对照和窄屏布局，未测可见窗口或手机。

- Rust 工作区库测试 401 项通过，另有 13 项依赖 GPU 或宿主的库测试、28 项阴影与材质等离屏测试、2 项测量器测试通过。环境释放与旧句柄失效、实例计算核选择单独复核。
- JS 663 项通过，3 项需要显式配置外部游戏路径的可选集成测试跳过，分别为求是之城、OX 和 Hillclimb。原生世界对照原来统计整张图的单通道数值种类，绿色方块和背景可与其他像素共享数值，导致误报。保留两条路径逐字节对照，改为断言纹理与更新前后应出现的 RGB 颜色。
- SDK 用法、格式、库和测量器 Clippy、Alpha-1 验收均通过。基准、画质与看板的构建步骤见[复跑说明](../tools/compare/lumen/README.md)。

```sh
cargo test --locked --workspace --lib
cargo test --locked -p tide3d -p tide3d-js -p tide3d-three --lib -- --ignored --test-threads=1
cargo test --locked -p tide3d --test three_shadows --test three_msaa --test three_pbr --test three_materials -- --ignored --test-threads=1
cargo test --locked -p tide3d-three --test environment -- --ignored
cargo test --locked -p tide3d --test dense_stream dense_updates_match_direct_and_rebuild_visible_ids -- --ignored
cargo test --locked -p tide3d-js --example offscreen-throughput
cargo build --locked --release -p tide3d-js --bin tide-js
node tools/three/build.mjs
TIDE_PREFAB_GPU=1 TIDE_OVERLAY_GPU=1 node --unhandled-rejections=strict --test --test-concurrency=3 $(git ls-files '*.test.mjs') packages/engine/test.mjs
node tools/three/sdk-usage.mjs
cargo tide verify alpha-1
```
