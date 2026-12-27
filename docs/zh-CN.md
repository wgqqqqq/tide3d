# Tide3D 快速开始

Tide3D 是一个用 Rust 编写的可嵌入 3D 引擎。桌面和浏览器共用同一套游戏逻辑、场景树、渲染器和着色器。应用自己管理窗口或画布、输入和刷新时机。

## 开始浮标挑战

![浮标挑战](mission.png)

在仓库根目录用稳定版 Rust 运行。`doctor` 检查本机工具链，`run desktop` 默认打开浮标挑战。

```sh
cargo tide doctor
cargo tide run desktop
```

用 **WASD 或方向键** 驾驶帆船，靠近红白相间的浮标即可收集，顺序不限。收齐三枚后驶向木栈桥，按 **R** 重新开始。完成下方的浏览器环境安装后，运行 `cargo tide run web`，打开[浮标挑战](http://127.0.0.1:8042/?mission)。点「航线回放」可以看完整路线，按方向键能随时接管。

| 目标 | 在仓库根目录执行 |
| --- | --- |
| 桌面自由航行 | `cargo tide run desktop island` |
| 桌面查看模型，文件修改后自动更新 | `cargo tide run desktop reef --watch examples/data/reef.glb` |
| 浏览器查看模型，文件修改后自动更新 | `cargo tide run web reef` |
| 构建 Android arm64 调试包 | `cargo tide build android` |
| 构建 iOS arm64 模拟器应用 | `cargo tide build ios` |
| 检查格式、测试与 Clippy | `cargo tide check` |
| 运行原生窗口、资源和 GPU 验证 | `cargo tide smoke` |

[命令行与环境配置](runner.md) · [世界与触发器](world.md) · [资源管理](resources.md) · [GPU 剔除](culling.md) · [GPU 蒙皮](skinning.md)

![在 Chrome WebGPU 上运行的珊瑚礁](reef.png)

## 查看骨骼动画

在仓库根目录运行桌面示例。拖动旋转视角，滚轮缩放，空格暂停，按 R 重置。

```sh
cargo run --release --locked --example island -- --reef
```

按下方说明启动网页后，打开[珊瑚礁](http://127.0.0.1:8042/reef.html)，可以拖动时间轴查看任意姿态。小丑鱼由 14,784 个三角形、5 节骨骼和两张 PNG 构成。模型来自仓库中的[生成脚本](../tools/reef.mjs)，可以离线重新生成。

[GLB 加载与材质接口](assets.md) · [iOS 和 Android 构建](mobile.md) · [NSH 嵌入示例](nsh.md) · [性能测试](benchmarks.md)

![在 Chrome WebGPU 上运行的灯塔岛](web-island.png)

## 在桌面运行灯塔岛

在仓库根目录执行，需要 Rust 工具链、图形桌面和兼容的 GPU。仓库里已包含场景数据。

```sh
cargo run --locked --example island
```

用 **WASD 或方向键** 把帆船开到木栈桥旁。移动方向跟随视角。按住鼠标左键拖动可绕岛旋转，滚轮缩放。靠岸成功后窗口标题会变为 Docked，按 **R** 重置，按 **Esc** 退出。小岛使用近似椭圆碰撞边界，自由航行模式下零散礁石是装饰。

## 在浏览器运行

前两行只需安装一次。最后一行在仓库根目录执行。

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
cargo tide run web island
```

用支持 WebGPU 的浏览器打开[本机灯塔岛](http://127.0.0.1:8042/)。构建产物都在 `target/web`。请通过本机 HTTP 或 HTTPS 服务访问，直接双击 HTML 文件无法加载 Wasm。

除了键鼠，也可以拖动左下角摇杆航行，在海面上拖动旋转视角，双指缩放。点击 **航线回放** 可以观看 156 步的示范航线。回放结束后按住 **←**，船会驶向黄色船锚并自动停靠。

## 验证两端一致性

浮标挑战按 60 Hz 运行，示范航线在第 63、247、509 步收集浮标，第 663 步靠岸。运行 `cargo tide smoke` 可以验证完成条件。[自动验证说明](../tools/web-parity.md)提供两端拾取时间和最终矩阵的对比命令。

自由航行保留单独的回放测试。

```sh
cargo run --locked --example island -- --replay
```

桌面窗口逐帧显示初始姿态和 156 步回放，最后输出帆船的变换矩阵。按[自动验证说明](../tools/web-parity.md)启动浏览器测试，可以比较两端的 16 个矩阵元素。航线特意停在自动靠岸范围之外，避免吸附到固定位置掩盖移动误差。

## 看代码

1. [场景核心](../crates/tide3d-core/src/lib.rs) 保留父子关系。移动帆船组时，船体、桅杆和船帆会一起更新。直接依赖 `tide3d-core` 可以在没有图形设备的环境里运行场景逻辑。
2. [渲染器](../src/render.rs) 接收可见实例，找到首尾差异，只上传这一段。示例里船的 47 个实例连续排列。移动船时上传 3,196 字节，初始全场景为 61,064 字节。这是实例缓冲区的写入量，不含相机和其他资源。
3. [共享游戏逻辑](../examples/common/game.rs) 处理 60 Hz 固定步长移动、碰撞、相机和回放。[桌面端](../examples/island.rs) 和[浏览器端](../examples/web/src/lib.rs) 分别接入窗口和画布。水面颜色和灯塔发光由[示例着色器](../examples/common/coast.wgsl)定义。
4. [NSH 适配层](../src/nsh.rs) 可以把一份静态场景快照交给宿主的 GPU 帧接口，默认关闭。下列命令无需窗口，会验证两条渲染路径并生成截图。

```sh
cargo run --locked --features nsh --example offscreen -- coast.png
```

## 当前能力与限制

- **渲染** 已有两条路径。灯塔岛使用方块实例批处理、正交相机和阴影。珊瑚礁使用索引三角网格、透视相机和 GGX 光照，支持不透明基础色贴图、金属度与粗糙度参数。
- **资产** 加载内嵌 PNG 的二进制 glTF，采样第一段动画。桌面与 WebGPU 优先使用计算着色器蒙皮，设备限制不足时自动使用 CPU。只覆盖部分 glTF 功能。three.js JSON 加载器仍只处理示例涉及的子集。
- **移动端** iPhone 16 模拟器在 iOS 18.6 上通过 Metal 显示了灯塔岛和三枚浮标。模拟器只验证了启动与场景显示。Android arm64 Vulkan 调试包已构建并验证签名及 16 KiB 对齐，运行仍需验证。两端还需真机测试。
- **性能** `sh bench/run.sh ~/workspace/three.js` 比较 Tide3D、three.js 和 Bevy 的 CPU 场景变换，并单独测量 Tide3D 离屏帧延迟。跨引擎完整渲染性能尚待验证。

[返回项目首页](../README.md) · [路线与验证范围](roadmap.md)
