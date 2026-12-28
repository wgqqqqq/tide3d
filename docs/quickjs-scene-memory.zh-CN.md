# Alpha-2 · QuickJS 场景订阅与矩阵内存

[架构基线](architecture-rfc-v1.zh-CN.md) · [增量同步](scene-ownership.zh-CN.md) · [原生纹理生命周期](native-startup.zh-CN.md) · [上一轮游戏对照](render-world-2.zh-CN.md)

仍然用普通的 `new THREE.Mesh(geometry, material)`、`mesh.position.x += 1` 和 `renderer.render(scene, camera)`。游戏无需登记对象、分配矩阵池或手动释放订阅。改动仅作用于受支持的原生脚本打包路径。独立 Rust API 和 Web 的 three.js 构造方式保持原样。

## 重复分配的来源

上轮求是之城在 macOS 离屏回放末尾，QuickJS 统计约 729.2 MiB，含 702,581 个对象。对象本体与属性分别约 48.2、49.9 MiB。剩余开销还包括属性布局、脚本、数组和底层缓冲。该统计不足以确定每个 TypedArray 的所有者。游戏可能长期持有可写的顶点数组，不能在上传后直接清空它。

- **共享属性布局**。之前首次订阅时，SDK 把数据属性改成访问器。在 QuickJS 中，这会让大量本可共享同一布局的实例各自保留一份属性描述。本轮在原生 r188 打包期接入 [Object3D 构造](../tools/three/native/tree-core.mjs)，让局部位置、缩放、四元数以及节点被观察的字段在初次赋值时就使用[共享的访问器](../packages/three/tree.js)。每个对象的数值仍然独立。订阅时核对访问器身份，变换的所有者仍由原有协议决定。未启用构造钩子时沿用首次订阅安装。属性描述不兼容时退回保守扫描。
- **按需矩阵**。局部矩阵和世界矩阵保持即时可用。额外的 `modelViewMatrix` 和 `normalMatrix` 在首次读取时创建，由节点持有，后续读取返回同一对象。已密封的节点用弱引用表保存结果。两项仍然不可枚举、不可替换，矩阵元素可以正常编辑。反射读取属性描述符会看到 getter。局部变换属性也会更早表现为 getter 与 setter。动态重定义、依赖内部属性布局的插件仍需单独验证。
- **成本**。一部分订阅工作移到了构造期。未渲染的物体也会建立观察字段。所有物体都用到两种延迟矩阵时，按需路径的缓存与首次读取会增加成本。不能用内存节省推算帧耗时或进程峰值。

## 独立回归

在仓库根目录准备好 `tools/three/native` 的依赖和配套 three.js 后运行。

```sh
THREE_DIR=../three.js cargo test --locked --release -p tide3d-js --lib heap_probe::retained_scene -- --ignored --nocapture
THREE_DIR=../three.js cargo test --locked --release -p tide3d-js --lib tree::tree_sdk -- --ignored --nocapture
```

[堆测量脚本](../tools/three/native/heap-probe.mjs)和 [Rust 测试](../packages/native-js/src/heap_probe.rs)分别在新运行时创建一个 Scene、一个父 Group 和 4,096 个子节点。每个阶段结束后执行一次循环垃圾回收，扣除加载测试脚本后的基线。编辑阶段包含 100 次单节点更新、换父和显式矩阵核对。释放时只保留一个脱离场景的 position 引用。三种配置共用同版 SDK 与可见性订阅，只切换构造布局和按需矩阵。

以下为 Apple M4 上一次运行的 QuickJS 保留堆增量，单位 MiB。无 GPU、游戏纹理或附加几何。时延不设硬阈值，命令输出另含各阶段计时和形状字节数。

| 配置 | 创建 | 首次同步与静止复用 | 编辑和换父 | 读取所有额外矩阵 | 释放 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 首次订阅安装访问器 | 15.87 | 22.76 | 22.76 | 22.76 | 0.008 |
| 构造时共享布局 | 16.69 | 17.73 | 17.73 | 17.73 | 0.010 |
| 共享布局和按需矩阵 | 13.62 | 14.66 | 14.66 | 19.04 | 0.012 |

首次绑定后，属性布局从 6,134,680 降至 858,856 字节，两项优化合计将本例保留堆降低约 35.6%。三款实际游戏的占比需另看原生回放。回放的 `quickJsEnd.shapes` 和 `quickJsEnd.shapeBytes` 记录运行时的布局数与字节数。它们已计入 `quickJsEndBytes`，不可重复相加。回放末值不会为测量额外强制垃圾回收。
