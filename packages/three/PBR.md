# MeshStandardMaterial 的三张数据贴图

Alpha-2 的实时场景渲染使用 three.js r188 对象与 Rust 的 wgpu 光照管线。用法见 [Forge Lab](../../examples/forge-lab/main.ts) 与[程序化纹理](../../examples/forge-lab/textures.ts)。同一套材质可表现设备上的压纹转子和驾驶游戏的金属部件。

```ts
import * as T from '@tide3d/three';
import { forgeMaps } from './textures';

const material = new T.MeshStandardMaterial({
  color: 0xe98146,
  roughness: 0.92,
  metalness: 0.78,
  ...forgeMaps(),
});
material.normalScale.set(0.8, 0.8);
```

## 支持范围

| 能力 | 状态 | 实际行为 |
| --- | --- | --- |
| `roughnessMap`、`metalnessMap` | supported | 片元按线性 G、B 分别乘粗糙度和金属度。可分用两张，也可共用同一张。GGX 保留原来 0.08 的最小粗糙度 |
| `normalMap`、`normalScale` | approximate | 逐像素解码 RGB 切线空间法线，支持独立 X、Y 强度和负值。用世界位置和 UV 导数构造切线框架，忽略顶点 tangent。退化 UV 保留几何法线，接缝与 r188 可能有差异 |
| 数据来源 | supported | 普通线性 RGBA8 二维图像和 `Uint8Array` 的 `DataTexture`，颜色空间用默认 `NoColorSpace` 或 `LinearSRGBColorSpace`。几何需要 `uv`，每张图都可单独设置变换、翻转、重复、镜像重复或边缘钳制 |
| 过滤与光照 | approximate | 数据贴图单级双线性采样。忽略自选过滤、mipmap 和各向异性。底色 `map` 仍按原有 sRGB 路径处理。环境反射、材质扩展、AO 与投影沿用旧路径 |
| 非法组合 | unsupported | 非标准材质路径、对象空间法线、缺 UV、非 UV0、sRGB 数据图和压缩、视频、立方体数据图会抛出错误。固定视图包 `TIDEGPU1` 未扩展，导出这些材质会报不支持 |
| 移动端实际显示 | untested | 原生绑定与 Web 复用着色器，真机画面需要独立验证 |

本次范围是公开材质属性的实时渲染。资产导入器如何提供这些属性须单独核对。已有 Rust `StandardMaterial`、8 个浮点数的调色板行与 32 字节顶点步长保持不变。绑定在绘制批次上处理，同材质实例可合批，数据图材质对象之间分批。每个带图批次使用 144 字节参数。图像版本按 `Source` 共享，G/B 引用同一个 Texture 时只采样一次，线性数据和 sRGB 底色分别上传。

修改像素后设 `texture.needsUpdate = true`。只改 `normalScale` 或数据图变换无需重新上传几何。图像尚未加载时使用标量或几何法线。检查 `renderer.info.tide` 的 `pendingSurfaceMaps`、`surfaceBatches`、`surfaceEdits`、`textureUploads` 和 `textureBytes`。最后一个持有该版本的批次释放后，桥接层移除图像句柄。不同相机间暂时隐藏的批次遵循原有保留策略。

## 复验

按[宿主说明](../../tools/three/native/README.md)准备依赖，在仓库根目录执行。

```sh
node --test tools/three/reference/pbr-maps.test.mjs
cargo test --locked -p tide3d --test three_pbr --test three_materials -- --ignored
node tools/three/build.mjs
node tools/three/reference/forge-lab.mjs
cargo tide play examples/forge-lab/main.ts --platform desktop
cargo tide play examples/forge-lab/main.ts --platform web
```

JS 测试检查共享、换版、失败重试、释放及不支持行为。Rust 离屏测试在同一平面上对比贴图与标量，检查两个通道以及法线强度的正负与归零。旧材质测试另行核对裁剪、阴影和透明混合。

示例从左到右是纯标量、仅法线、法线加 G/B。按空格或点击右上角可暂停和恢复。Web 测试给示例追加观察和切图函数，通过浏览器触控暂停、空格恢复，在暂停时只撤掉第三个转子的一张图。对比剔除 HUD 的三块区域，任一 RGB 通道相差超过 2/255 即计为变化。每张图都应只影响第三块，恢复后计数归零。完整截图、原始与验证包标识和计数写入 `target/forge-lab-check/web`。验证结果不能推断移动端性能或与原版 three.js 的逐像素一致性。
