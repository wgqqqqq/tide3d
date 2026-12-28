# Alpha-2 · 原生材质表的增量提交

[架构基线](architecture-rfc-v1.zh-CN.md) · [研发计划](engine-plan.zh-CN.md) · [场景树和实例](render-world-2.zh-CN.md) · [多遍着色器](render-passes.zh-CN.md)

## 游戏侧

继续直接修改 three.js 材质。默认场景绘制会读取当前属性，开发者无需注册材质或手动选择传输方式。

```ts
const surface = new THREE.MeshStandardMaterial({ color: 0x6699cc })
scene.add(new THREE.Mesh(new THREE.BoxGeometry(), surface))
renderer.render(scene, camera)
// 在下一帧更新
surface.roughness = 0.25
surface.emissive.g = 1
renderer.render(scene, camera)
```

## 数据路径

- [SDK](../packages/three/scene.js) 按材质和网格标记保存弱引用缓存。网格标记区分阴影、顶点色、HDR 与整批颜色。着色器替代材质按物体隔离。每遍重新读取材质值，八个编码后的分量相同时复用行和分组键。屏幕曝光开关、发光色、粗糙度、透明度和纹理寻址等改动都可在材质版本不变时生效。几何与纹理上传仍遵循各自的版本协议。
- 本遍的材质表按第一次出现的顺序去重。普通网格的颜色可以经实例流更新，材质表无需改动。同一材质因投影或接收阴影不同可占多行。物体隐去、重新排序或换材质会按最终槽号重新核对，尾部删除只需缩短表。
- 首次绘制、Web、旧宿主或上次提交失败后发送完整表，每行八个 Float32。原生端的后续提交沿用相机和场景的一次调用，携带当前行数与有变化的行，每条编辑由一个槽号和八个 Float32 组成。[Rust 宿主](../packages/native-js/src/materials.rs) 检查完整性、排序、值与新增槽，批量更新常驻表。着色参数的语义校验、解码和 GPU 绘制仍使用原有路径。最大行数 255。
- GPU 数据包的布局不变。本次覆盖常规场景绘制。ShaderPass 仍使用独立的绘制表。材质属性读取和分组还在 JS 中。如果频繁调整顺序导致所有槽都变化，增量包比完整表多每行四字节。

## 可观察的开销

`renderer.info.tide` 按遍更新。下列计数独立于实际 GPU 上传和显示耗时。

| 字段 | 含义 |
| --- | --- |
| `materialVariants` | 本遍参与绘制的材质键和网格标记组合数，去重前统计 |
| `materialReused` | 其中复用了同一组合上一次编码记录的数量 |
| `materialSlots` | 不同材质可合并后的表行数。ShaderPass 沿用原有程序计数 |
| `materialEdits` | 完整表的行数或增量包的编辑行数 |
| `materialBytes` | 材质表提交的数组字节，已包含在 `transferBytes` 中。纯相机移动且各槽相同时可降至零 |

## 验收

在仓库根目录安装好原生 JS 工具依赖，并准备配套的 three.js r188 后执行。最后一条需要桌面 GPU。

```sh
cargo test --locked --release -p tide3d-js --lib materials::
node tools/three/renderer-test.mjs
node --test tools/three/reference/materials.test.mjs
cargo build --release --locked -p tide3d-js --bin tide-js
node --test tools/three/reference/materials-native.test.mjs
```

在 Apple M4 的 macOS Metal 离屏回放中，24 个标准材质经历颜色、发光、粗糙度、色调映射、可见性和顺序变化。640 × 400，含预热共 36 步。关闭增量接口时材质数组总计 26,976 字节，开启后为 4,044 字节。第 5 和 35 号帧的 RGBA 读回逐像素一致。此项仅比较两种材质传输策略，整款游戏的时间与画质需单独验证。
