# Alpha-2 原生执行与外部游戏回放

[研发计划](engine-plan.zh-CN.md) · [架构基线](architecture-rfc-v1.zh-CN.md) · [上轮兼容范围](external-games.zh-CN.md) · [几何预处理](native-geometry.zh-CN.md)

优先保持同一份游戏脚本、同一套 three.js 对象。原生宿主采用 QuickJS 和 wgpu，Rust 核心可独立调用。没有引入新方言或切换运行时。本轮以 `73a3af6` 为旧版，三款上游游戏文件都未修改。模块映射、输入和平台适配由仓库内的测试宿主承担。

后续版本的原生扫描、蒙皮、视锥检测与两轮桌面对照见[场景树 2.0](scene-tree-2.zh-CN.md)。本文保留上一轮的实现与基线。

## API 与状态所有权

```ts
import * as THREE from '@tide3d/three'

const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera(55, 1.6, 0.1, 100)
camera.position.z = 4
const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
scene.add(mesh)
const renderer = new THREE.WebGLRenderer()
renderer.setAnimationLoop(() => {
  mesh.rotation.y += 0.01
  renderer.render(scene, camera)
})
```

1. **场景树**。JS 继续持有对象身份、父子关系和局部属性。QuickJS 下普通自动变换节点按场景建立 Rust `TransformTree`。SDK 扫描局部变换与父槽，使用 Float64Array 一次提交变更。Rust 缓存世界矩阵，按父子顺序传播，只返回受影响的行。为了保留原来的 Matrix4 及其 elements 引用和直接写入语义，SDK 仍逐帧回填矩阵。摄像机、蒙皮或手动矩阵子树可回退，任意用户覆写会使整个场景按原遍历顺序更新。显式 updateMatrixWorld 与即时查询仍可用。Web 保持 JS 矩阵路径。场景分批、剔除和对象生命周期尚未整体迁入 Rust。
2. **着色器**。受支持的 ShaderMaterial 直线表达式转为 WGSL compute。设备端保留输入、贴图、参数块与可写顶点缓冲。数值 uniform 变化时只写参数并重新计算颜色。使用原有的逐顶点取样再插值语义，支持受限 GLSL、单张 RGBA8 贴图。未实现任意逐片元程序或通用 onBeforeCompile。设备能力不足时走原有 CPU 路径，超出兼容范围的程序继续显式报告。这里的 compute 独立于 GPU 可见性裁剪，不能把这三款游戏都算作启用了 GPU Driven。
3. **资源与地形**。Rust 批量处理符合条件的索引网格顶点打包、稀疏索引压缩、法线和包围体。Rust 自有的 Terrain 按上传预算选出页请求，最多四个参与线程并行采样，同步等待后按优先级发布。需要单线程时使用 `terrain.jobs(tide3d::world::Jobs::serial())`。高度函数必须是纯函数。第三方游戏自定义的噪声、采样、道路拼接和侵蚀仍在 JS。
4. **性能与真机**。离屏回放保留每个模拟步的所有渲染遍。读取统计、等待队列和截图在 CPU 提交计时区间之外。使用随机启动票据、场景名和清单摘要拒绝旧结果。真机采集器要求指定物理设备和已有开发包，单独保存结果。离屏成功不推断实际呈现。

## 三款游戏的四端实测

Apple M4。原生离屏统一 640 × 400、固定输入、步长 1/30 秒。每组 36 步，排除前 6 步后按 30 个观测值计算 P50 和 P95。完成时间另含串行队列等待。P95 采用升序第 29 项。下面是第一轮四端测试中的三组原生结果，单位为毫秒。多个平台在同机运行，存在负载干扰。

| 游戏 | macOS Metal | iPhone 16 模拟器 iOS 18.6 Metal | Android 17 ARM64 模拟器 Vulkan GFXStream |
| --- | ---: | ---: | ---: |
| 求是之城 | 68.93 / 105.38 | 79.61 / 105.49 | 264.73 / 530.20 |
| Hillclimb | 12.48 / 32.47 | 13.45 / 16.89 | 32.79 / 54.62 |
| OX Alpha | 45.73 / 86.97 | 42.68 / 59.36 | 160.91 / 294.12 |

Chrome 159 原版 WebGL2 与 Tide3D WebGPU。统计相邻画布提交的时间间隔。校园固定日间高画质，交叉顺序两轮。Web 的提交速率与原生的 CPU 耗时不可直接换算成上屏帧率。

| 游戏 | 画布 | 样本 | 原版提交/秒 | Tide3D 提交/秒 | 原版间隔 P95 ms | Tide3D 间隔 P95 ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 求是之城 | 800 × 500 | 120 | 58.72 | 53.85 | 20.0 | 28.8 |
| Hillclimb | 960 × 600 | 60 | 60.02 | 59.58 | 18.7 | 19.9 |
| OX Alpha | 800 × 500 | 60 | 60.03 | 59.93 | 17.5 | 20.8 |

### 结果边界

- **求是之城**。同一原入口，走路位移 5.313237。Web 额外使用 640 × 400 做操作对照。Mac 首轮矩阵阶段中位数 35.12 ms，分批 10.90 ms，同步 8.52 ms。每步中位 6,510 个 Rust 变换槽，148 个矩阵更新，传输 43,968 字节，364 个分支走兼容路径。8 个着色批次在 GPU 更新。QuickJS 结束时约 819 MiB。下一步优先减少场景扫描和回填，避免重复维护整棵场景。
- **Hillclimb**。保留完整赛道、车辆、物理、相机和 1,941 个采样点。原生三端油门、转向和刹车的六个观测点一致。首轮 Mac 初始化 45.48 秒，其中上游 rebuildTrack 占 45.36 秒。整段回放中 Rust 法线与包围体只占约 4.65 毫秒，需要进一步拆分赛道生成。React、排行榜和音频未接入原生回放。
- **OX Alpha**。原入口进入比赛，前 60 个比赛步只模拟，随后 36 步每步 8 遍，第 96 步位移 51.462287。多遍的节点计数包含重复遍历，部分计时不可用。网页小地图和 HUD 未合成。
- **画质**。原生末帧与 macOS 对照，iOS 三款 RGB 平均绝对误差依次为 0、2.24050、0，Android 为 0.00803、2.24382、0.0000013，量程 0–255。Hillclimb 的随机纹理影响数值。Web 原版对照能看到校园地面颗粒、阴影、远山和山脊差异。各原生端画面相近不能证明和原版效果相同。

### 桌面复测

第二轮等并行构建和模拟器任务结束后，每个游戏依次单独运行新版与旧版。沿用相同脚本入口、输入与采样边界。下表中每格顺序为旧版 → 新版。首轮与复测方向不一致时暂不认定有稳定收益。

| 游戏 | 首轮 CPU P50 ms | 串行 CPU P50 ms | 串行 CPU P95 ms | 串行初始化 s | 串行峰值 RSS MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| 求是之城 | 76.92 → 68.93 | 71.47 → 67.77 | 104.89 → 98.51 | 83.82 → 68.04 | 909.81 → 1238.92 |
| Hillclimb | 8.02 → 12.48 | 12.36 → 8.71 | 18.71 → 13.19 | 36.09 → 36.58 | 116.19 → 115.05 |
| OX Alpha | 49.39 → 45.73 | 70.44 → 43.91 | 157.62 → 72.29 | 31.26 → 28.94 | 84.64 → 117.06 |

校园 CPU 中位数两轮均下降，串行复测降幅约 5.2%。复测中矩阵阶段中位数仍为 35.78 ms。校园首轮 RSS 由 784.8 降至 721.5 MiB，串行复测却明显升高。OX 的 RSS 两轮均升高。峰值 RSS 来自 macOS 的 time -l，易受系统内存压力影响，尚不能将增量归因到某个模块。Hillclimb 两轮的提交中位数方向相反。每轮只有 30 个样本，尚无长时间稳态结论。

四端回放使用同一批游戏脚本。后续追加的 Rust 自有 Terrain 并行分页只在独立测试中覆盖。设备打包检查与断开缓冲区的异常保护不计入游戏优化收益。

## 复测方法

日常默认执行 [Web 与 macOS 双端回归](render-world-2.zh-CN.md#验收和后续)。以下为额外的四端回归流程，包含移动应用构建和模拟器操作。

依赖和上游版本按[校园](../tools/campus/replay-probe.md)、[赛车](../tools/three/reference/hill.md)、[摩托](../tools/three/reference/ox.md)准备。全部输出放在私有构建目录。操作本地可信游戏，不提交 JS 包、设备应用或第三方素材。

```sh
cargo tide check
node tools/three/build.mjs
cargo build --locked --release -p tide3d-js --bin tide-js
node tools/three/tree-test.mjs
node --test tools/three/native/*.test.mjs tools/three/reference/*.test.mjs tools/compare/devices.test.mjs
cargo test --locked -p tide3d --test three_materials --test three_streams -- --ignored
THREE_DIR=../three.js cargo test --locked -p tide3d-js --lib geometry_sdk -- --ignored --nocapture

export TIDE_SCENE=probe
root="$(mktemp -d)"
TIDE_JS_OUT="$root/city" node tools/three/native/application.mjs ../qiushi-city/game --walk
TIDE_JS_OUT="$root/hill" node tools/three/reference/hill-native.mjs ../hillclimb
TIDE_JS_OUT="$root/ox" node tools/three/reference/ox.mjs ../ox-alpha-3d-game native
for game in city hill ox
do
  export TIDE_JS_OUT="$root/$game"
  node tools/three/native/mac.mjs entry
  sh examples/mobile/build-ios.sh
  node examples/mobile/js.mjs ios "$SIM" entry
  TIDE_ANDROID_EMULATOR=1 sh examples/mobile/build-android.sh
  node examples/mobile/js.mjs android "$ANDROID_SERIAL" entry
  node tools/three/native/profile.mjs "$TIDE_JS_OUT"/results/*/entry.json
done
TIDE_JS_OUT="$root/city" node tools/campus/replay-probe.mjs
node tools/three/reference/hill-native.mjs --verify "$root"/hill/results/*/entry.json
TIDE_JS_OUT="$root/web-ox" node tools/three/reference/ox.mjs ../ox-alpha-3d-game three tide
TIDE_JS_OUT="$root/ox" node tools/three/reference/verify-ox.mjs "$root/web-ox/tide.json"
```

`profile.mjs` 汇总同一模拟步中的所有遍，再求分位数。有缺项时输出 null。stepMs 包含同步进入 Rust 的时间，matrixMs 包含扫描、变换、回填和兼容分支，这些区间有重叠。QuickJS 末值、进程峰值 RSS、GPU 显存是不同指标。

### 手机真机

本机已构建 Android ARM64 开发 APK 和未签名的 arm64 iPhone 应用，并逐字节核对了包内三份脚本。ADB 只发现模拟器，Xcode 的物理设备不可用。尚无手机真机数据，iOS 设备包仍需配置开发签名。下列采集命令只对已安装的可信开发包运行，不安装或替换手机应用。

```sh
export TIDE_JS_OUT="$root/suite" TIDE_SCENE=probe
node tools/three/native/probe-suite.mjs "$TIDE_JS_OUT" city="$root/city" hill="$root/hill" ox="$root/ox"
TIDE_ANDROID_EMULATOR=0 sh examples/mobile/build-android.sh
TIDE_IOS_DEVICE=1 sh examples/mobile/build-ios.sh
node tools/compare/devices.mjs list
# 在选定设备装好对应的开发包后运行
for game in city hill ox
do
  node tools/three/native/probe-device.mjs ios "$IPHONE_ID" "$game"
  node tools/three/native/probe-device.mjs android "$PHONE_SERIAL" "$game"
done
```

真机实测仍需完整应用的触控、音频、后台恢复和持续上屏测试。上述采集器只验证离屏的 CPU、队列完成、QuickJS 内存和画面。
