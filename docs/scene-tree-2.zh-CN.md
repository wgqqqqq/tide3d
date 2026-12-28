# Alpha-2 · Rust 场景树 2.0 与原生执行

[架构基线](architecture-rfc-v1.zh-CN.md) · [研发计划](engine-plan.zh-CN.md) · [上一轮原生执行与复测方法](native-execution.zh-CN.md) · [程序化几何](native-primitives.zh-CN.md)

后续进展见[场景树 3.0 与 Rust Render World](render-world.zh-CN.md)。

本轮以 `8a53d5e` 为对照。Rust 核心只处理数据，QuickJS 对象访问放在独立的宿主包。三个第三方项目的工作树没有改动。应用照常使用 `@tide3d/three`，无需手工标脏、创建镜像树或注册批处理。

```ts
import * as THREE from '@tide3d/three'

const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera(55, 1.6, 0.1, 100)
camera.position.z = 4
const box = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ color: 0x22bbcc }))
scene.add(box)
const renderer = new THREE.WebGLRenderer()
renderer.setAnimationLoop(() => {
  box.rotation.y += 0.01
  renderer.render(scene, camera)
})
```

**校园在 macOS 上的两轮矩阵优化收益接近。** 矩阵阶段中位数分别下降 29.9% 和 30.7%，整步 CPU 中位数分别下降 14.3% 和 17.5%。两轮末帧均与旧版逐像素一致。启动时间第二轮只缩短 0.22 秒，仍有约 69 秒的初始化工作。Hillclimb 整步中位数两次均下降，OX Alpha 方向相反，需要继续拆分多遍开销。

## 四项实现及边界

| 方向 | 已接入 | 保留的路径 |
| --- | --- | --- |
| 场景树 | 每个场景根独立持有 Rust 缓存。每遍只调用一次扫描，按父子次序更新受影响的局部和世界矩阵。标准 SkinnedMesh 和 Bone 参与传播 | JS 持有对象身份、层级和局部属性。绑定逆矩阵仍由 three.core 计算。显式矩阵查询立即执行。相机、手动矩阵和用户覆盖保留回退 |
| 渲染调度 | 至少 16 个合格网格时，Rust 在材质求值和上传前批量测试包围球，合并相机和阴影可见性。返回与输入同序的字节掩码 | Rust 只处理这一段粗剔除。可见对象遍历、材质分批、排序仍有 JS 工作。变形网格、小批和自定义包围体走原路径。实例专用 GPU 可见性独立。多遍 ShaderPass 尚未接入此批量测试 |
| 程序化生成 | 原生打包时给固定版本 r188 的构造器加可选入口，Rust 生成盒、平面、球、圆柱和圆锥的属性、索引和分组。未改上游文件。Rust 项目也可以直接用 `PrimitiveMesh` | 单个网格同步生成。其他版本、异常参数和超限请求保留 JS 构造器。上游自定义地形、路网和侵蚀仍在 JS |
| 内存和启动 | 宿主直接从仍存活的 Rust 画布取非预乘 RGBA，省去 JS 端的像素快照。调整 QuickJS 初始 GC 阈值，大场景在清空启动任务后主动回收一次。分段记录初始化耗时 | 仍生成供纹理使用的 Rust 像素缓冲。脚本访问过 `.data` 后可能改写像素，缓存有效时保留原上传路径。没有提高应用堆上限 |

`renderer.info.tide` 提供最近一遍的统计。`matrixNativeScan` 表示宿主直接访问对象。`matrixUpdates` 计重算节点，`matrixWrites` 计实际写入的局部及世界矩阵标量，`matrixSkins` 计随树处理的蒙皮对象。`nativeCullBytes` 计输入和输出视图的大小，Rust 借用输入，不能按同等字节量推算内存复制。`geometryStats()` 的生成次数、顶点和耗时是全程累计。

## 校园的矩阵瓶颈

早期实现加速了普通对象，但中间版仍把 364 个分支交还给 JS。一次额外插桩中，矩阵阶段中位数 46.51 ms，扫描 22.54 ms，回退 24.47 ms。另一次并行编译期间的中间版整步曾达 107.94 ms。这些诊断样本只用来定位开销。各阶段分位数分别计算，不能直接相加。

| macOS，每步中位数 | 旧版 | 新版 |
| --- | ---: | ---: |
| Rust 变换槽 | 6,510 | 13,398 |
| 重算节点 | 148 | 473 |
| 回退分支 | 364 | 0 |
| 显式矩阵包，字节 | 43,968 | 0 |
| SDK 统计的全部提交视图，字节 | 92,172 | 214,039 |
| 渲染分批，ms | 9.71 | 9.16 |
| 同步，ms | 8.49 | 10.21 |

新版覆盖了更多节点，每步中位只写入 6,753 个矩阵标量。旧版只算普通槽就要固定写入 6,510 × 32 个标量，另外还会更新回退子树。新版保留 Matrix4 及其 elements 的对象身份，脚本对数组的直接修改、重新挂接和两种绑定模式都有回归测试。为兼容直接写入，扫描和核对仍然遍历全树，显式矩阵包归零也仍有 QuickJS 属性访问。

批量可见性每步检测 979 个对象。新的视图共 165,835 字节，其中包含世界矩阵，导致总计数字节反而增加。下一步可以让剔除直接按 Rust 变换槽读取矩阵，并复用未变的包围体。需要同时验证重排、换父、阴影和手动矩阵场景。这个改动比单纯扩大批量更值得先测。

## 四端游戏回放

Apple M4，Chrome 159。Web 比较原版 WebGL2 和 Tide3D WebGPU 相邻画布提交的间隔，表中显示每秒提交次数。原生为 QuickJS + wgpu，统一 640 × 400 离屏、固定 1/30 秒模拟步，每组 36 步剔除前 6 步。表中原生数值为 CPU 提交 P50 / P95，单位 ms。计入脚本、Rust 同步调用和命令提交，显式等待 GPU 完成与读回另计。两类数值均不代表上屏 FPS。

| 游戏 | Web 原版 / Tide3D，次/秒 | macOS Metal | iOS 模拟器 Metal | Android 模拟器 Vulkan |
| --- | ---: | ---: | ---: | ---: |
| 求是之城 | 60.04 / 58.86 | 56.51 / 82.33 | 64.41 / 85.72 | 184.36 / 305.60 |
| Hillclimb | 54.37 / 60.04 | 10.16 / 14.54 | 18.16 / 21.63 | 28.34 / 32.58 |
| OX Alpha | 59.94 / 60.51 | 41.01 / 62.59 | 45.59 / 63.06 | 142.61 / 213.90 |

- **求是之城** `4e04504`。校园日间高画质，Web 800 × 500 交叉顺序两轮各 60 次，另取 640 × 400 行走截图。原生加载 449 个模块，排除 4 个音频导入。Web 行走和三原生端位移均为 5.313237。原生末帧 617 次绘制、16,332 个实例，8 个着色批次使用 GPU 计算。
- **Hillclimb** `d96aff3`。Web 960 × 600，60 次。原生测试调用上游赛道、车辆、物理、渲染器和相机，包含完整地形和 1,941 个采样点，未合成 React 页面。油门、转向、刹车在六个观测点一致。网页和原生抓图时刻不同。
- **OX Alpha** `20e5ca2`。Web 800 × 500，60 次。原生保留前 60 步比赛模拟并跳过绘制，随后每步 8 遍，第 96 步位移均为 51.462287。没有绘制网页 HUD。原生回放没有验收音频、网络和完整存档流程。

末帧全图 RGB 通道平均绝对误差，8 位量程 0 到 255。Hillclimb 的随机纹理会影响误差。

| 游戏 | 新旧 macOS | iOS 与新版 macOS | Android 与新版 macOS |
| --- | ---: | ---: | ---: |
| 求是之城 | 0 | 0 | 0.0072409 |
| Hillclimb | 2.2694701 | 2.2339128 | 2.2462669 |
| OX Alpha | 0 | 0 | 0.0000013 |

校园地面颗粒、门廊光照、赛车远山和摩托山脊轮廓可见差异。跨原生端一致也仍需用 Web 原版核对视觉效果。手机为 iPhone 16 iOS 18.6 模拟器和 Android 17 ARM64 GFXStream 模拟器。本机登记的 iPhone 不可用，ADB 仅发现模拟器。没有真机帧率、功耗或持续热负载结论。

## 桌面配对与启动

首次逐游戏先旧后新，Web 和 iOS 已完成，Android 模拟器仍在运行。复测交换先后顺序，Hillclimb 期间 Android 仍在回放，其他两组复测时已结束。两表均按旧版 → 新版列出。每次用独立进程、各版本对应的 release 宿主和脚本包，脚本摘要在运行前后核对。短样本受主机负载影响，不能只挑更快的一组。

| 首次配对 | CPU P50 ms | CPU P95 ms | 矩阵 P50 ms | 初始化 s | 峰值 RSS MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| 求是之城 | 65.95 → 56.51 | 84.64 → 82.33 | 35.41 → 24.82 | 72.39 → 66.07 | 1309.73 → 1300.53 |
| Hillclimb | 10.64 → 10.16 | 13.47 → 14.54 | 1.34 → 1.09 | 36.89 → 37.00 | 124.36 → 109.62 |
| OX Alpha | 38.55 → 41.01 | 58.81 → 62.59 | 6.25 → 3.79 | 29.95 → 29.28 | 117.34 → 119.30 |

| 反向复测 | CPU P50 ms | CPU P95 ms | 矩阵 P50 ms | 初始化 s | 峰值 RSS MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| 求是之城 | 67.22 → 55.46 | 138.43 → 108.07 | 35.25 → 24.44 | 68.92 → 68.70 | 1589.19 → 1215.97 |
| Hillclimb | 9.27 → 7.11 | 12.98 → 11.11 | 1.12 → 0.60 | 34.12 → 35.67 | 126.22 → 119.62 |
| OX Alpha | 41.67 → 36.42 | 60.97 → 54.26 | 6.74 → 3.34 | 28.74 → 29.63 | 119.53 → 120.39 |

- **内存**。QuickJS 末值为回放结束时的 `memory_used_size` 快照。首次配对按校园、Hillclimb 和 OX 的顺序为 819.11 → 721.32、25.43 → 19.80、30.36 → 29.84 MiB。进程峰值 RSS 来自 macOS `/usr/bin/time -l`，受其他分配和系统内存压力影响。两者均不能代表显存。
- **启动**。初始化从建立宿主开始，排除设备创建。首次配对新版校园入口执行 5.53 秒，执行挂起任务 60.42 秒，大场景主动回收约 116 ms。全程 Rust 画布上传 14.23 MiB。`jobsMs` 包含异步初始化触发的实际工作，不能归因为纯调度开销。
- **生成**。三款分别有 1,052、862、201 次基础几何生成走 Rust。Hillclimb 首次新版初始化 37.00 秒，上游 `rebuildTrack` 占 36.88 秒。全程基础几何生成只占 14.49 ms。应优先分解地形采样与赛道构造。
- **多遍**。OX 首次配对的矩阵阶段下降，但逐步扣除八遍矩阵时间后，更新的其余部分 P50 从 31.37 增至 37.12 ms。该区间包含业务和多遍渲染。反向复测中整步方向反转，两轮只有矩阵阶段均改善。还需要分遍计时才能判断原因。

## 如何复测

按[三款原生回放与设备检查](native-execution.zh-CN.md#复测方法)准备依赖和独立输出目录。Web 使用[校园测试](../tools/campus/replay-probe.md)和[赛车](../tools/three/reference/hill.md)、[摩托](../tools/three/reference/ox.md)对应的 three 与 Tide3D 模式。两个版本分别构建，保留对应的 `tide-js`、清单、脚本和回放输出。每次运行前先设置该版本对应的 `TIDE_JS_OUT` 和 `TIDE_JS_BIN`。在仓库根目录执行以下额外检查。

```sh
cargo tide check
THREE_DIR=../three.js cargo test --locked --release -p tide3d-js --lib -- --include-ignored --nocapture
cargo test --locked -p tide3d --test three_materials --test three_streams -- --ignored
node --test tools/three/reference/*.test.mjs tools/three/native/*.test.mjs tools/compare/devices.test.mjs
node tools/three/native/document-test.mjs
npm test --prefix packages/engine
/usr/bin/time -l node tools/three/native/mac.mjs entry
node tools/three/native/profile.mjs "$TIDE_JS_OUT"/results/{macos,ios,android}/entry.json
```

`profile.mjs` 对每个模拟步中的各渲染遍先求和再计算分位数，缺失的阶段保留 null。`tree_sdk` 独立用 6,510 个普通节点、148 处变动和额外手动矩阵分支做交替测试。该合成输入的标量写入从 208,320 降至 592，不能拿这个比例代表校园。`geometry_sdk` 比较九种构造，覆盖属性、索引、材质组、类身份及回退。
