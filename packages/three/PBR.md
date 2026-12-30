# MeshStandardMaterial 的数据贴图与场景环境光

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

## 无全景图的金属

已有的 `AmbientLight` 和 `HemisphereLight` 会同时照亮非金属和金属，不用增加假光源。漫反射按法线区分天光与地面光，镜面反射方向由观察方向和法线共同确定。粗糙表面会模糊地平线。标准材质在 Rust 和 GPU 路径使用构建时生成的 16 × 16 GGX 积分表。环境图与上述光源叠加，先检查是否把同一照明计入两次。该近似不提供附近物体的实时反射。

## 高光强度与颜色

`MeshPhysicalMaterial` 用 `ior` 和线性 `specularColor` 得到介质的正入射反射率，再乘 `specularIntensity`。开启 `specularIntensityMap` 时，其 A 通道也乘入强度。掠射反射率从该强度向金属的 1 插值。直接光、环境光多次散射和折射共用这个值。直接光计算基底漫反射时只扣除介质反射，镜面项另按金属度混合。清漆保持独立的 4% 正入射反射率。

r188 的 Schlick 指数拟合在正入射时仍有很小的掠射项。仅将 `specularColor` 设为黑色会保留它。要关闭非金属基底的镜面反射，将 `specularIntensity` 和 `metalness` 都设为 0。清漆、薄膜和织物是独立的材质层。

## 自动多级纹理

普通 RGBA8 底图和各张表面贴图可分别设置 `minFilter`、`magFilter` 和各轴环绕方式。启用 `generateMipmaps` 并选择四种 Mipmap 缩小过滤之一时，Rust 从第零级生成完整链。sRGB 颜色在线性空间求平均，数据图保留线性通道。三线性缩小配合线性放大时，`anisotropy` 可设为 1 至 16。其余过滤组合采用各向同性采样。只需一级时，缩小与放大可以独立选 `NearestFilter` 或 `LinearFilter`。

## 手动多级纹理

`DataTexture.mipmaps` 从第 0 级到 1×1，以下代码传入程序生成的两级完整纹理。普通网格可直接赋给 `MeshBasicMaterial.map` 或只使用一张底图的 `MeshStandardMaterial.map`。

```ts
const base = new Uint8Array(2 * 2 * 4).fill(255);
const map = new T.DataTexture(base, 2, 2);
map.mipmaps = [map.image, { width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255]) }];
map.generateMipmaps = false;
map.minFilter = T.LinearMipmapLinearFilter;
map.magFilter = T.LinearFilter;
map.needsUpdate = true;
const material = new T.MeshStandardMaterial({ map });
```

- 完整链路支持 RGBA8、UV0、线性或 sRGB、各轴独立 ClampToEdge 或 Repeat、各向异性 1。每级宽高除以二向下取整，最小为 1。各级独立提供紧密排列的 `Uint8Array`。编辑像素后设置 `needsUpdate`。
- 选择带 Mipmap 的四种缩小过滤之一。片元 `texture2D` 或 `texture` 会根据屏幕足迹选级，顶点阶段默认取第零级。显式 `textureLod` 支持完整手工级别，也支持 `generateMipmaps = true` 的 RGBA8 自动多级链。单级 RGBA8 数据图也能选择最近邻采样。
- 手工链限于普通网格的独立底图及着色器输入，点精灵、表面贴图和同时使用表面贴图的底图请使用自动生成。启用不支持的手工链会报错。底图按绘制批次绑定，跨批次共享手工链尚有重复上传成本。环境反射使用独立的过滤器。
- 运行 `node tools/three/reference/sampling-check.mjs` 查看灰卡、显式和隐式级别、斜视棋盘读回结果。准备步骤见[暮色石廊](../../examples/dusk-gallery/README.md)。

## 粗糙玻璃和色散

```ts
const glass = new T.MeshPhysicalMaterial({
  side: T.DoubleSide,
  transparent: true,
  transmission: 1,
  thickness: 0.4,
  ior: 1.5,
  roughness: 0.1,
  dispersion: 2,
});
```

- 当帧有透射批次时，在显示变换之前捕获不透明标准绘制，沿用相机的 1× 或 4× 采样并解析为 RGBA16F 多级纹理。`renderer.transmissionResolutionScale` 取值范围为 (0, 1]，默认 1。粗糙度、折射率和图像宽度共同决定层级。每级用四次双线性采样做双三次重建，再插值相邻层。屏外出射点回退到环境反射图。
- `dispersion` 为有限非负数，默认 0 时使用一条折射光线。正值按 r188 的折射率差分别计算红、绿、蓝通道的出射点和衰减距离，红光折射率下限为 1。折射率为 1 时没有色散和粗糙折射。要观察色边，请用非零厚度和有清晰明暗边界的背景。
- `DoubleSide` 透射批次先捕获背面。若同时设置 `transparent: true`，主画面先画背面再画正面，设 `forceSinglePass: true` 可合并主画面的两次绘制。
- 当多个物体叠放时，先按组和对象的 `renderOrder` 排序，同一优先级从远到近。每层用前一层的线性 HDR 结果作为入射光。每轮保留深度和主画面的多采样颜色，最后一层才解析 MSAA。额外颜色资源最多两张同尺寸单采样 RGBA16F 多级纹理，逐层交替读写。仅有一个单面物体时保留一张，没有透射批次时释放。
- 即使 `transparent` 为 `false`，共享几何和材质的多个透射网格仍有各自的排序键。`renderer.info.tide.transmissionBatches` 报告 GPU 可见性计算之前提交的批次数。`renderer.info.tide.transmissionLayers` 报告计划使用的层数。最多八层，超过时最近七个批次各占一层，其余共用最远层的输入。`InstancedMesh` 内部不拆分，各实例之间没有二次折射。交叉表面依赖对象中心排序，无逐像素深度剥离。
- 普通透明对象、自定义 ShaderMaterial 与 HUD 不进入折射源。暂不支持无限递归折射。当 `scene.background` 与 `scene.environment` 共享全景纹理时，可将 `scene.backgroundBlurriness` 设为 0 到 1。正值从常驻全景立方图生成单独的角度高斯模糊结果，按半径选取 16 到 256 的面宽并双三次采样。天空与折射源使用相同的模糊度和背景强度，背景旋转独立。改变非零模糊度会重新计算模糊图，不需要重新上传全景或重新过滤 GGX 光照。

```ts
const material = new T.MeshPhysicalMaterial({ transmission: 1, ior: 1.5, thickness: 0.1 });
const geometry = new T.SphereGeometry(1, 48, 32);
const front = new T.Mesh(geometry, material);
const rear = new T.Mesh(geometry, material);
rear.position.set(0.6, 0, -2.5);
scene.add(front, rear);
```

## 薄膜、织物和拉丝金属

```ts
const film = new T.MeshPhysicalMaterial({
  iridescence: 1, iridescenceIOR: 1.67,
  iridescenceThicknessMinimum: 395, iridescenceThicknessMaximum: 405,
});
const velvet = new T.MeshPhysicalMaterial({
  color: 0x782210, sheen: 0.8, sheenColor: 0xff9250, sheenRoughness: 0.7,
});
const brushed = new T.MeshPhysicalMaterial({
  metalness: 1, roughness: 0.3, anisotropy: 0.75, anisotropyRotation: Math.PI / 4,
});
```

三种强度都在 [0, 1] 内，可与透射、清漆及彼此组合。强度为零时对应的贴图不占槽。改强度、厚度、颜色或角度后下一次绘制会同步，无需设置 `material.needsUpdate`。这些近似按受影响对象计入 `renderer.info.tide.physicalApproximations`。角度用弧度，薄膜厚度用纳米。材质的 `anisotropy` 控制反射方向分布，纹理的同名属性控制缩小过滤。

## 支持范围

| 能力 | 状态 | 实际行为 |
| --- | --- | --- |
| `bumpMap`、`bumpScale` | approximate | 在标准材质的法线槽读取线性 UV0 高度图的 R 通道。用相邻屏幕像素的高度差扰动法线，`bumpScale` 可取负值。存在 `normalMap` 时优先使用法线贴图。退化三角形保留几何法线 |
| `roughnessMap`、`metalnessMap` | supported | 片元按线性 G、B 分别乘粗糙度和金属度。可分用两张，也可共用同一张。默认使用线性数据，显式声明 `SRGBColorSpace` 时使用 sRGB 纹理视图，先解码再过滤。GGX 粗糙度下限为 0.045，并根据几何法线的屏幕导数增大粗糙度 |
| `normalMap`、`normalScale` | approximate | 逐像素解码 RGB 切线空间法线，支持独立 X、Y 强度和负值。用世界位置和 UV 导数构造切线框架，开启材质各向异性且有可用的顶点切线时，底层和清漆法线改用该切线。退化 UV 保留几何法线，接缝与 r188 可能有差异 |
| Phong 高光 | supported | `MeshPhongMaterial` 可用 `specularMap` 的 R 分量调节直接光高光，支持线性或 sRGB 输入，并可叠加切线空间法线 |
| `alphaMap` | supported | 使用线性 G 通道乘底图透明度和材质不透明度，支持独立变换及 `alphaTest` 裁剪 |
| `emissiveMap` | supported | Standard、Physical、Lambert 与 Phong 可单独使用 RGBA8 UV0 发光图，采样 RGB 乘 `emissive` 与 `emissiveIntensity`，不乘底色。支持 sRGB、线性和无颜色空间。纹理与底色相同时复用采样。支持独立变换和翻转，详见[夜港](../../examples/nightport/port.ts) |
| `MeshPhysicalMaterial` 清漆 | approximate | 实时路径使用 `clearcoat` 和 `clearcoatRoughness` 两个标量。各量化为 8 位，叠加 GGX 高光和环境反射。清漆默认使用几何法线，可用 `clearcoatNormalMap` 和 `clearcoatNormalScale` 单独指定切线空间法线与强度，支持负值。仅标量时无需 UV。量化损失会在 `renderer.info.warnings` 按材质记录一次 `CLEARCOAT_UNORM8`。可用 `clearcoatMap` 的 R 通道和 `clearcoatRoughnessMap` 的 G 通道分别调制两个标量。见[车漆](../../examples/apex-drive/coupe.ts) |
| `iridescence` 虹彩 | approximate | 在空气、薄膜和基底间计算视角相关的两阶干涉。直接光混合菲涅耳项，间接光对金属与介质分别计算。无厚度图时取上限，零厚度关闭干涉。要求 `iridescenceIOR` ≥ 1，厚度上下限非负且有序 |
| `sheen` 织物 | approximate | 线性 `sheenColor` 乘强度，`sheenRoughness` 在 [0, 1] 内。直接光采用 Charlie 分布和 Neubelt 可见性，间接光采用方向反照率拟合。两者都扣除底层反射能量，AO 只遮蔽间接光 |
| `anisotropy` 各向异性 | approximate | 直接光用各向异性 GGX，间接光根据观察方向与副切线弯折反射法线。静态平滑网格的四分量 `tangent` 用八面体编码，每轴 11 位并保留手性。与顶点色、UV1 AO 或变形同时使用显式切线会报错。无切线或平面着色时需要 UV0，用屏幕导数构造切线框架，退化 UV 保持各向同性 |
| `MeshPhysicalMaterial` 透射 | approximate | 无需环境图即可使用 `new T.MeshPhysicalMaterial({transmission: 1, thickness: 0.2, ior: 1.5, roughness: 0})`。折射方向及出射点由法线、折射率、模型缩放和厚度决定。支持 `transmissionMap` R、`thicknessMap` G、`alphaMap` G，`attenuationColor` 和 `attenuationDistance` 控制体吸收。介质高光支持 `specularIntensity` 和 `specularColor`，可分别乘以 `specularIntensityMap` 的 A 通道和 `specularColorMap` 的 RGB。按出射点投影采样当帧 HDR 颜色，支持粗糙折射、`dispersion`、双面玻璃背面捕获和至多八层折射。每个材质记录一次 `TRANSMISSION_SCREEN_SPACE`。详见[粗糙玻璃和色散](#粗糙玻璃和色散) |
| 数据来源 | supported | 普通线性 RGBA8 二维图像和 `Uint8Array` 的 `DataTexture`，颜色空间用默认 `NoColorSpace` 或 `LinearSRGBColorSpace`。几何需要 `uv`，每张图都可单独设置变换、翻转、重复、镜像重复或边缘钳制 |
| 表面过滤 | approximate | 底图、法线、清漆法线、发光、遮蔽、透射等贴图各有独立采样器。物理材质的法线图请求各向异性且过滤组合不支持时，记录 `PHYSICAL_NORMAL_FILTER` |
| `aoMap` | approximate | Standard 和 Physical 对线性 RGBA8 UV0 或 UV1 纹理的 R 分量逐片元采样，`aoMapIntensity` 调节间接光遮蔽。漫反射与镜面反射分别计算多次反弹补偿，清漆反射使用独立的镜面遮蔽。直接光和自发光不随 AO 变化。UV1 使用未占用的顶点色通道，分量小数部分 12 位，支持 ±1024 个重复区间。暂不支持手工 AO 多级链。旧顶点近似仅允许显式 `legacy` 模式 |
| 非法组合 | unsupported | 对象空间法线、缺 UV、非 UV0、标为 sRGB 的法线、粗糙度等线性数据图和压缩、视频、立方体数据图会抛出错误。固定视图包 `TIDEGPU1` 未扩展，导出这些材质会报不支持 |
| 移动端实际显示 | untested | 原生绑定与 Web 复用着色器，真机画面需要独立验证 |

## 组合多种物理贴图

`MeshPhysicalMaterial` 在 WebGPU 和 Metal 上为下列 11 种扩展属性及 `roughnessMap`、`metalnessMap` 共用 4 个采样槽。相同采样可驱动多个属性。底图、发光、法线、清漆法线、AO 和透明遮罩各有独立槽位。超过 4 个不同采样时，SDK 在上传前报告无法分配的属性。把同一材质的多个遮罩打包到一张 RGBA8 图里，仍通过原有 three.js 属性访问。

```ts
const material = new T.MeshPhysicalMaterial({
  clearcoat: 1, clearcoatRoughness: 0.45,
  clearcoatMap: coating, clearcoatRoughnessMap: coating, // R、G
  sheen: 1, sheenColor: 0xffffff, sheenRoughness: 1,
  sheenColorMap: velvet, sheenRoughnessMap: velvet, // RGB、A
  iridescence: 1, iridescenceMap: film, iridescenceThicknessMap: film,
  anisotropy: 0.8, anisotropyMap: brush,
});
```

| 属性 | 通道 | 采样约定 |
| --- | --- | --- |
| `transmissionMap` | R | 线性，乘以透射率 |
| `thicknessMap` | G | 线性，乘以厚度 |
| `clearcoatMap` | R | 线性，乘以清漆强度 |
| `clearcoatRoughnessMap` | G | 线性，乘以清漆粗糙度 |
| `specularIntensityMap` | A | 线性，乘以介质高光强度 |
| `specularColorMap` | RGB | 线性或 sRGB，在线性空间过滤 |
| `iridescenceMap` | R | 线性，乘以薄膜强度 |
| `iridescenceThicknessMap` | G | 线性，在厚度下限与上限之间插值 |
| `sheenColorMap` | RGB | 线性或 sRGB，在线性空间过滤并乘以织物光泽色 |
| `sheenRoughnessMap` | A | 线性，乘以织物粗糙度 |
| `anisotropyMap` | RGB | 线性，RG 解码到 [−1, 1] 后归一化并旋转，B 乘以强度 |

这些属性支持 RGBA8、UV0、各自的变换和采样器。多个纹理共享 `Source` 且 UV 矩阵、翻转、环绕、颜色空间、过滤和多级采样设置一致时，片元着色器只读取一次。更改克隆纹理的 UV 变换会独占采样槽，仍可复用图像分配。`sheenRoughnessMap` 和 `specularIntensityMap` 读取的 A 保持线性，可和声明为 sRGB 的颜色图共用。需要线性 R、G 或 RGB 的扩展遮罩不能绑定到 sRGB 纹理。`clearcoat` 为零时不绑定清漆贴图。`transmission` 为零时不绑定透射和厚度贴图。

[激活条件与采样分配](physical-factors.js)供几何 UV 检查、释放订阅和图像上传共用。采样角色使用带标记的位掩码，见 [Rust 绑定约定](../../src/app/bridge.rs)。升级时请同步构建 SDK 与 Rust 宿主。

本次范围是公开材质属性的实时渲染。资产导入器如何提供这些属性须单独核对。已有 Rust `StandardMaterial`、8 个浮点数的调色板行与 32 字节顶点步长保持不变。绑定在绘制批次上处理，同材质实例可合批，数据图材质对象之间分批。普通表面图传递 192 字节参数，带逐片元 AO 时传递 224 字节。使用独立清漆法线、透射等扩展物理属性时，变更批次传递 480 字节参数和 36 字节图像句柄。相同多级生成方式的图像版本按 `Source` 共享，G/B 引用同一个 Texture 时只采样一次，线性数据和 sRGB 底色分别上传。

修改像素后设 `texture.needsUpdate = true`。只改 `normalScale` 或数据图变换无需重新上传几何。图像尚未加载时使用标量或几何法线。检查 `renderer.info.tide` 的 `pendingSurfaceMaps`、`surfaceBatches`、`surfaceEdits`、`textureUploads` 和 `textureBytes`。最后一个持有该版本的批次释放后，桥接层移除图像句柄。不同相机间暂时隐藏的批次遵循原有保留策略。

## 用全景图照亮场景

Alpha-2 第七轮沿用 three.js r188 的 `Scene` 和 `DataTexture`。下例用地面、天空和一块暖色高光创建一张小型等距柱状环境图。把它赋给角色和关卡所在的场景即可。相机移动时，平滑金属会反映观察方向的变化，粗糙表面的高光更宽。

```ts
import * as T from '@tide3d/three';

const scene = new T.Scene();
const width = 64, height = 32;
const rgba = new Uint8Array(width * height * 4);
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const sun = Math.abs(x - 48) <= 3 && Math.abs(y - 21) <= 2;
    const color = sun ? [255, 221, 153] : y < 16 ? [22, 17, 14] : [68, 124, 203];
    rgba.set([...color, 255], (y * width + x) * 4);
  }
}
const panorama = new T.DataTexture(rgba, width, height);
panorama.mapping = T.EquirectangularReflectionMapping;
panorama.needsUpdate = true;
scene.environment = panorama;
scene.environmentIntensity = 0.45;
scene.environmentRotation.y = Math.PI / 8;
```

| 能力 | 状态 | 实际行为 |
| --- | --- | --- |
| 全景图 | supported | 实时后端接收可读的 RGBA8 二维图像。默认 `DataTexture` 先放南极一行，最后放北极一行。北极在首行时设 `flipY = true`。默认颜色空间与 `LinearSRGBColorSpace` 按线性值读取，`SRGBColorSpace` 在预过滤前解码，忽略 Alpha |
| 线性 HDR 全景 | supported | `new T.DataTexture(halfs, width, height, T.RGBAFormat, T.HalfFloatType)`，其中 `halfs` 为 `Uint16Array` 的 IEEE 754 半精度位模式。设置等距柱状反射映射，颜色空间为线性或默认值。Rust 将全景转换为线性立方图，保留超过 1 的辐亮度。见[示例](../../examples/showcase/runtime.ts) |
| 环境光照 | approximate | [GPU 预过滤](../../src/environment.wgsl)采用 r188 的 PMREM 粗糙度映射。镜面层为 256×256 或 512×512，较窄的 GGX 反射瓣使用 256 个重要性采样，按各自的立体角读取源图多级纹理。最后三级按立体角积分 16×16 的源图六面，8×8 的末级也提供漫反射所用的余弦加权平均。清漆独立使用自己的法线和粗糙度 |
| 材质与角色 | approximate | 静态、实例和蒙皮网格共用光照。标准材质及受支持的物理材质使用法线和 G/B 贴图，Phong 的直接光使用 Blinn–Phong 高光颜色、光泽度和高光贴图，Lambert 只取漫反射。Basic 和受支持的 Phong 材质按反射或折射方向的像素覆盖范围选择源图层级，支持 `CubeReflectionMapping` 和 `CubeRefractionMapping`，按 `MultiplyOperation` 混合，`reflectivity` 和 `refractionRatio` 各量化为 8 位。材质旋转须为零。Toon 使用两档光照。环境图与场景中的灯光叠加。可把同一张环境图赋给 `scene.background` 显示远景 |
| 动态调整 | supported | `environmentIntensity` 默认为 1，须有限且非负。设为 0 暂停照明并保留预过滤结果。`environmentRotation.y` 按弧度绕竖轴旋转。恢复强度、转动相机或绕 Y 轴旋转都无需重新上传图像 |
| 不支持的组合 | unsupported | 暂不支持 Float32 全景、直接传入压缩的 .hdr 文件、压缩图、视频、普通二维渲染目标、绕 X/Z 轴旋转或固定视图包 `TIDEGPU1`。严格路径拒绝同一视图内互相冲突的环境和强度。显式 `legacy` 路径保留 `environmentApproximations` 计数 |

每个渲染器保留一套活动环境图。标准和物理材质可共享同一张 `envMap` 与强度。请使用 `scene.environment`，或在没有场景环境时使用 `scene.background` 对应的原图或 `PMREMGenerator` 生成的探针。

- 六面等大的方形立方图可按面直接上传。RGBA8 每面边长上限为 1024，线性 RGBA16F 为 512。文件立方图转换水平轴，`CubeCamera` 按渲染目标的方向采样。共享同一立方图时，背景可直接采样源图，独立应用背景旋转与强度。超过上限或同时为玻璃保留线性 HDR 背景时，SDK 改用不超过 1024×512 的全景代理。独立全景背景的显示代理上限为 2048×1024。
- `PMREMGenerator.fromScene(sky)` 保存 28 个浮点参数。首次用作环境光时，GPU 以相同的大气函数生成六个 256×256 HDR 面并预过滤。修改可见天空的参数不会改变已捕获的光照。更新光照时重新捕获并释放旧探针。此路径要求直接传入 `Sky`，不能从快照读取全景像素。
- `PMREMGenerator.fromScene(scene, sigma)` 在 CPU 上以六个 256×256 的线性 HDR 面捕获不透明网格，支持深度、裁切、实例、贴图、环境光、方向光、点光源距离衰减和自发光。按面法线近似漫反射，省略投影与镜面反射，报告 `PROBE_ROOM`。非零 `sigma` 以弧度指定球面高斯模糊，GPU 分两次滤波后生成源图各级。程序化 `Sky` 单独使用 1024×512 线性全景快照，云层与模糊仍为近似。
- 动态 `CubeCamera.update(renderer, scene)` 可读取当前蒙皮姿态。RGBA8 每面上限 64×64，`new WebGLCubeRenderTarget(size, { type: HalfFloatType })` 每面上限 256×256。更新前隐藏镜面自身。当半浮点目标按 256 像素捕获，每面只有一个程序化 `Sky` 且立方相机没有旋转时，保留大气参数快照并在 GPU 上生成环境。参数不变时复用，不提供 CPU 六面像素。透明物体、阴影和自定义着色器不进入动态捕获。
- 首次绘制上传源图并在 GPU 上生成多级纹理。只供 Basic 使用的镜球无需 GGX 预过滤。后续打开环境光照会复用源图，完成所需的 GGX 过滤。修改像素后设 `texture.needsUpdate = true`。
- 切到没有环境图或环境图尚未就绪的视图时，渲染器绑定空纹理并关闭环境光照。重返同一图像版本时，复用驻留的立方图、预过滤结果与可选的透射全景，重新应用当前视图的强度与旋转。调用 `texture.dispose()` 可释放活动或暂时未绑定的探针，调用 `renderer.dispose()` 会清空该渲染器的缓存。
- 每个渲染器最多保留 3 个探针，含当前探针。GPU 纹素预算为 48 MiB，计入各级立方图、模糊背景和透射全景。优先淘汰最久未用的探针。单个超预算探针仅在使用期间保留，解绑即淘汰。预算不含 CPU 副本、驱动分配和已提交但尚未执行完毕的绘制。

通过 `renderer.info.tide.environmentMap` 区分 `none`、`pending`、`equirectangular`、`equirectangular-hdr`、`sky-hdr`、`cube` 和 `cube-hdr`。`environmentBakes` 统计本次提交的探针源图版本数。`environmentCacheHits` 统计本次成功重新绑定的探针数，连续使用同一探针时为 0。`textureBytes` 包含传给 Rust 的图像字节，GPU 分配另计。两个 256 像素面宽的 RGBA16F 立方图含各自的多级纹理约占 8 MiB，512 像素时约占 32 MiB。

Rust 可用 `BatchRenderer::environment_stats()` 查看累计纹理写入、写入字节、GGX 预过滤、重绑命中和预算淘汰次数，以及当前驻留量。原始立方图和可选的透射全景各计一次写入，GPU 生成的大气和多级纹理不计上传。用 `cargo test --locked -p tide3d-three --test environment -- --ignored` 对照 HDR、空环境、重返与显式释放后的离屏像素及计数。

### 清晰的共享 HDR 背景

当 `scene.background` 与正在照明的 `scene.environment` 或材质 `envMap` 引用同一张 RGBA16F 等距柱状全景图，且 `backgroundBlurriness` 为 0 时，直接显示和玻璃折射共用一张北极朝上的线性图。背景强度、旋转独立于照明。切换透射率、背景强度或曝光无需重传原图。若首次从模糊背景切到清晰背景，需重新上传以保留线性图。普通二维背景、独立的显示全景图、立方图与预过滤的 PMREM 纹理仍使用各自的采样路径。

- r188 将全景图转换为面宽等于图高的立方图。着色器按观察方向找到该面四个相邻纹素的中心，各自双线性读取全景图，在 HDR 空间插值后再做显示转换。避免预先压缩为显示颜色产生的高光损失，也无需分配六张额外的高清面。立方图接缝及高频区域仍有近似。
- 每个活动探针保留至多 2048 × 1024 的 RGBA16F 图，CPU 和 GPU 各至多 16 MiB。超限输入按完整级缩小到界限内。显示与透射共用，省去原来的 RGBA8 显示代理。片元阶段共用 16 个采样纹理绑定槽，已含这一张线性背景图。上述大小为原始纹素容量，不含照明立方图、临时工作集或驱动开销。
- `cargo test --locked -p tide3d --test three_shadows shared_hdr_background -- --ignored` 用一张经线两侧颜色不同的 HDR 图检查采样方向、线性增益、关闭间接光以及无效设置后的恢复。用 `clearcoat_and_specular_masks` 筛选同一套离屏测试，检查强度归零和同强度下的高光颜色通道。

## 复验

按[宿主说明](../../tools/three/native/README.md)准备依赖，在仓库根目录执行。

```sh
node --test tools/three/reference/pbr-maps.test.mjs
cargo test --locked -p tide3d --lib environment:: -- --include-ignored
cargo test --locked -p tide3d-three --lib gpu_scene_filters -- --ignored
cargo test --locked -p tide3d --test three_pbr --test three_materials -- --ignored
cargo build --locked -p tide3d-js --bin tide-js
TIDE_JS_BIN="$PWD/target/debug/tide-js" node --test tools/three/reference/environment-native.test.mjs
cargo check --locked -p tide3d-three --target wasm32-unknown-unknown
node tools/three/build.mjs
node tools/three/reference/physical-maps.mjs
node tools/three/reference/forge-lab.mjs
cargo tide play examples/forge-lab/main.ts --platform desktop
cargo tide play examples/forge-lab/main.ts --platform web
```

使用 `cargo test --locked -p tide3d --test three_shadows -- --ignored --test-threads=1` 在可用 GPU 上检查清漆与高光遮罩实际采样的通道、可见面与阴影裁切、视空间法线、动态灯光和透射。筛选 `transmission` 可单独检查移动标记、粗糙度扩散、红蓝分离、镜像双面体吸收、跨物体色标投影、遮挡、显式排序、八层上限、缩放与清空重建。筛选 `physical_layers` 可验证遮罩通道、薄膜厚度、织物光泽、旋转切线和强度归零。单独使用 `node --test tools/three/reference/pbr-maps.test.mjs` 可检查 SDK 的句柄复用、属性变更与显式报错。

[组合材质专项](../../tools/three/reference/physical-maps.js)把 11 项属性打包进 4 张常量 RGBA8 图，另用独立标量材质核对通道、强度和颜色空间。分别关闭清漆、织物、薄膜并旋转拉丝方向。对比原版 r188 WebGPU、Tide3D WebGPU 和 QuickJS 原生离屏。查看 `target/physical-maps/report.json` 和 18 张 640 × 400 截图。13 项全开（额外包含透射与厚度）由 SDK 绑定测试覆盖。此专项没有验证任意材质组合或移动端画质。

JS 测试检查共享、换版、失败重试、释放及不支持行为。Rust 离屏测试在同一平面上对比贴图与标量，检查两个通道以及法线强度的正负与归零。过滤测试读取 sRGB 和线性缩小纹理、最近邻放大以及 Phong 高光的像素。旧材质测试另行核对裁剪、阴影和透明混合。

GPU 环境专项读取正负 Z 面各级中心像素，核对 HDR 常量、光源方向、粗糙度和球冠光源的解析余弦积分，并检查启用照明时的源图复用及释放。

环境光专项在原生 QuickJS 中运行五组离屏回放，每组 36 帧，读取 640×400 的第 5 和第 35 个 tick。关闭全部显式灯光，比较金属、非金属、不同粗糙度和带数据贴图的 GPU 蒙皮平面。检查相机与环境旋转改变反射、强度降低时高光变暗、Basic 颜色保持不变、强度归零或清空环境图后整张图恢复。每组只预过滤一次。这一测试只覆盖离屏绘制，Web 编译、交互窗口和手机显示分别验证。

示例从左到右是纯标量、仅法线、法线加 G/B。按空格或点击右上角可暂停和恢复。Web 测试给示例追加观察和切图函数，通过浏览器触控暂停、空格恢复，在暂停时只撤掉第三个转子的一张图。对比剔除 HUD 的三块区域，任一 RGB 通道相差超过 2/255 即计为变化。每张图都应只影响第三块，恢复后计数归零。完整截图、原始与验证包标识和计数写入 `target/forge-lab-check/web`。验证结果不能推断移动端性能或与原版 three.js 的逐像素一致性。
