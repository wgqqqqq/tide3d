# LUMEN · Tide3D 实时光影三部曲

Alpha-2 R45 展示样例。用同一份 [场景入口](./reel.js) 在 WebGPU 和 QuickJS + Metal 运行。所有造型、天空、波纹和照明都由代码生成，未改变渲染器或 SDK。每幕 8 秒。

| 章节 | 画面来源 | 拖动时的变化 |
| --- | --- | --- |
| [日冕之海 · Umbra](./eclipse.js) | 全屏 ShaderMaterial 绘制吸积盘、远山与水面反射。光线弯曲为艺术近似 | 光带倾角、地平线和视差 |
| [霓虹跃迁 · Slipstream](./slipstream.js) | 全屏 ShaderMaterial 求视线与连续八边形光门的交点，插值内壁与灯带 | 入弯视点和镜头侧倾 |
| [虹彩之结 · Nacre](./nacre.js) | 曲线扫掠网格与 220 颗实例化玻璃珠。半精度 HDR 棚灯全景、薄膜、清漆、透射和色散 | 雕塑旋转及光照响应 |

要比较帧率、GPU 功耗和画面差异，请看[三路实测与离线对比页](../../tools/compare/lumen/README.md)。

### 离线 WebGPU

从仓库根目录运行。依赖与 [three.js 开发工具](../../tools/three/native/README.md) 相同。已有构建和依赖时，可直接执行最后两条。

```sh
npm install --prefix tools/three/native
node tools/three/build.mjs
node examples/lumen/build.mjs
node examples/lumen/smoke.mjs
```

用支持 WebGPU 的 Chrome 打开 `target/lumen/LUMEN.html`。单文件内含 SDK 和 Wasm。测试使用断网的无头 Chromium，检查三幕出图、切换、暂停拖动、继续播放和竖屏布局。系统偏好减少动态效果时，页面初始暂停。

- 数字 1、2、3 或左右方向键切换章节，空格暂停或继续。暂停后仍可拖动。
- 点击画面或按 H 隐藏和恢复控制栏。F 切换全屏。
- 如需带预览图和配乐的版本，用 `node examples/lumen/build.mjs OUTPUT STILLS SCORE.m4a`。STILLS 目录应包含 `thumb0.jpg`、`thumb1.jpg`、`thumb2.jpg`。带图版本在 WebGPU 不可用时标出静帧预览。配乐默认关闭，用 M 切换。缺省构建无配乐和预览图。

### macOS 无窗口录制

```sh
cargo build --locked --release -p tide3d-js --bin tide-js
node examples/lumen/record.mjs target/lumen/metal 0:3.65,1:0.64,2:3.12
target/release/tide-js --record target/lumen/metal/bundle.js target/lumen/metal 3840 2160 3
```

每个采样点使用从零开始的章节序号和幕内秒数。上述命令得到三份 RGBA8 和对应 JSON。检查 `backend` 为 `Metal`、`surface` 为 `false`。用 `act0`、`act1`、`act2` 代替采样列表，可分别导出 480、960、480 个时间样本，记得同步调整末尾帧数上限。全片采集使用 2560 × 1440，第二幕每两个相邻采样取平均，缩至 1920 × 1080 后按 60 帧每秒剪辑。录制帧率由时间采样指定，不能据此推算设备的实时速度。
