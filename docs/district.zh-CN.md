# District 街区生成与实例更新

[Alpha-2 第二十六轮](engine-plan.zh-CN.md) 用[《掌上城市》](../examples/pocket-city/main.ts)验证可复用的程序化布景。用 `District` 排列静态实例，动态车辆独立使用 [RoadNetwork 和 NetworkFlow](../packages/engine/NETWORK.md)。街区、灯光和车辆可以分别更新。

## 生成一片街区

在已有 `scene` 的 TS 模块中，让一个单位立方体生成 16 栋楼。切换昼夜时不用重建场景。

```ts
import * as T from '@tide3d/three';
import { District } from '@tide3d/engine/kits';

const block = new T.BoxGeometry();
const town = new District(42);
const transform = new T.Matrix4();

town.blocks({ columns: 4, rows: 4, size: 20, street: 6 }, (x, z, width) => {
  const h = 3 + town.random() * 10;
  transform.makeScale(width * 0.7, h, width * 0.7).setPosition(x, h / 2, z);
  town.stamp(block, transform, 0xffdab0, 0x355281);
});

const district = town.build(scene);
district.name = 'Hillside';
// 在夜间开关的事件处理器中调用。传 false 恢复白天。
town.night(true);
```

- `new District(seed)` 接受安全整数，默认 1，生成器使用低 32 位。相同种子和相同调用顺序产生相同的 `random()` 序列，结果落在 [0, 1)。
- `blocks(options, visit)` 在 XZ 平面以原点为中心，先沿 +X 再沿 +Z 遍历。回调依次得到中心 x、中心 z、可用边长、从 0 起算的列号和行号。行列为正整数，`size` 为相邻地块的中心间距，街宽满足 `0 <= street < size`。可用边长等于 `size - street`。道路和地表由作者绘制。
- `stamp(geometry, matrix, day, night?)` 立即复制局部变换，所以可以复用同一个 `Matrix4`。颜色用 sRGB 十六进制整数，缺省夜色沿用日色。
- `build(parent)` 将同一个几何对象的所有实例合成一个 `InstancedMesh`，返回挂到父节点上的 `Group`。复用几何对象才能合批。构建后不能继续添加实例或重复构建。组件采用 `MeshBasicMaterial`，可用顶点色绘制明暗。需要 PBR 或动态受光时可单独创建网格。
- `night(value)` 只切换该街区的调色板。重复设置同一值不会再标记颜色更新。海水、路灯、投影和环境光的组织见 [city.ts](../examples/pocket-city/city.ts)。
- 离开关卡时调用 `town.dispose()`，移除整组并销毁实例和材质。共享几何体由调用方管理，最后一个使用者退出后再调用 `block.dispose()`。

《掌上城市》用 9 × 9 个路口围出 8 × 8 个地块，间距 20，路宽 6.4。省下一排地块作为运河。种子 42 生成 6,069 个静态实例，分为 9 批，再加当前可见的投影或灯光层。100 辆车分为车身、车顶和车灯 3 批。整城在下述测试中共 13 次绘制。

## 通用实例同步

同一 `InstancedMesh` 只改颜色时，SDK 向 Rust 提交颜色数组。只改变带色实例的变换时，SDK 提交矩阵和父变换。对直接使用 three.js 风格 API 的代码，写完数组仍需设置对应的 `instanceColor.needsUpdate` 或 `instanceMatrix.needsUpdate`。应用无需选择桥接方法。

[SceneSync](../packages/three/scene.js) 在首次绘制、几何重新上传、属性或底层数组替换、实例数、材质槽或父变换改变、两个版本同时变化时提交完整数据。不提供 `sync_channel` 的宿主仍使用完整提交。[Rust 桥接层](../packages/three/src/lib.rs) 从渲染器已有的 CPU 快照复用另一通道。[GPU 写入](../src/driven.rs) 继续按变化区间提交，每条记录包含 64 B 矩阵与 4 B 颜色和材质索引。

该实现跳过未变化的通道，变化通道仍会整批传输。只改一辆车的颜色依然发送这批车全部颜色。`BufferAttribute.addUpdateRange()` 在这条桥接路径中尚未用于裁剪数组。

## 如何验证

在仓库根目录准备 [three.js r188、WebGPU 与 Rust 构建工具](../tools/three/native/README.md)，安装 Playwright 和 Chrome。可用 `PLAYWRIGHT_PATH` 指定 Playwright 的 `index.mjs`，用 `CHROME_PATH` 指定浏览器可执行文件。

```sh
node tools/three/build.mjs
cargo build --locked --release -p tide3d-js --bin tide-js
node --test packages/engine/district.test.mjs packages/three/instance-channel.test.mjs
cargo test --locked -p tide3d-three --lib
node tools/three/reference/city/channels.mjs --native
```

省略最后一条命令中的 `--native` 可单独验证 Web。[验收脚本](../tools/three/reference/city/channels.mjs) 使用《掌上城市》的 TS 入口，只替换时钟和输入适配器。两组共享同一套渲染器、SDK 和场景。对照组隐藏可选的 `sync_channel` 方法。两个宿主分别检查各自两组的模拟状态、绘制次数、实例数、几何和 GPU 实例写入，以及昼夜两张捕获的字节一致性。

### 本轮记录

Apple M4，macOS 27.2.1。Chrome 159.0.8154.113 无头 WebGPU，800 × 520，8 帧。QuickJS + Metal 离屏，640 × 400，36 帧。使用默认 sRGB、4× MSAA、全城视角，未封道。第 0 帧初始化，第 1 帧保持不动，随后每次绘制前推进一个固定模拟步。第 3 帧切换到夜景，第 6 帧恢复白天。Web 对照第 5、7 帧的 PNG，原生对照第 5、35 帧的 RGBA，两组各自逐字节相同。下表单位为 B/帧。

| 动作 | Web 完整提交 | Web 分通道 | Metal 完整提交 | Metal 分通道 | 两组 GPU 实例写入 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 初始化 | 528,256 | 528,256 | 528,345 | 528,345 | 433,160 |
| 静止 | 384 | 384 | 224 | 224 | 0 |
| 车辆移动 | 20,976 | 19,776 | 20,816 | 19,616 | 20,400 |
| 移动并切夜 | 628,024 | 237,832 | 627,968 | 237,776 | 433,160 |
| 移动并切回白天 | 510,088 | 119,896 | 510,032 | 119,840 | 433,160 |

每个移动帧节省 100 辆车身的 RGB 数组，共 1,200 B。昼夜变化额外省去 6,069 个静态矩阵和 9 个父矩阵，共 388,992 B。切换时仍有灯光层或投影层的几何提交。

**测量边界**　提交量采用 `renderer.info.tide.transferBytes`，包含视图、材质、几何和实例等提交数组，未计入路网模拟返回的数据。QuickJS 可借用 TypedArray，Wasm 胶水会复制这些数组，提交字节不等于实际内存复制量。`instanceBytes` 只统计 GPU 实例缓冲写入。该测试验证同步范围和图像一致性。它没有测量屏幕呈现速度、功耗或移动端嵌入体验，也无法据此推断 FPS 增益。
