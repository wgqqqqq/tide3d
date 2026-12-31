# 灯光、天空、粒子与后处理

在 `@tide3d/three` 的场景中直接使用标准网格和材质。`@tide3d/engine` 提供可按需组合的渲染组件。下面的函数可放在关卡构造回调中，角色和地面由游戏提供。

```ts
import * as T from '@tide3d/three';
import { StudioLighting, ParticleEmitter, ColorGrade, type Game, type Level } from '@tide3d/engine';

function setup(game: Game, level: Level, player: T.Mesh, floor: T.Mesh) {
  const light = level.own(new StudioLighting(game.scene, { radius: 14 }));
  player.castShadow = true;
  floor.receiveShadow = true;
  light.sun.intensity = 2.8;

  const sparks = level.own(new ParticleEmitter(level.root, { color: 0xffbb40, speed: 5 }));
  level.onInput('interact', () => sparks.burst(player.position, 48));
  level.onTick(({ delta }) => sparks.update(delta));

  const grade = level.own(new ColorGrade({ saturation: 0, vignette: 0.4 }));
  game.postProcess = grade;
  grade.enabled = false;
  level.onInput('jump', () => { grade.enabled = !grade.enabled; });
}
```

这里角色是 `level.root` 的直接子节点。交互键释放火花，跳跃键切换黑白。只需灯光可保留前四行函数体。已有布光时可以单独添加粒子或调色。完整示例见[天球仪](../../examples/light-lab/main.ts)。

## 灯光

`new StudioLighting(game.scene)` 增加一盏平行光、一个半球光和一张 64×32 的程序化等距柱状环境图，适合固定区域内的关卡。用 `MeshStandardMaterial` 设置 `metalness` 和 `roughness` 可看到环境反射。基础材质 `MeshBasicMaterial` 适合不受光的灯带。

- `center: new T.Vector3()` 和 `radius: 12` 定义世界空间阴影中心与正交投影半宽。默认 `shadows: true`。Game 自动创建的渲染器已开启 `shadowMap`，自带渲染器要设置 `renderer.shadowMap.enabled = true`。网格分别设置 `castShadow`、`receiveShadow`。模型组需遍历子网格。
- `light.sun` 和 `light.sky` 是标准 three.js 灯光。运行时可切换 `light.sun.castShadow` 和 `light.environmentEnabled`。每个视图支持一个朝上半球光，`StudioLighting` 和 `Atmosphere` 各带一个，避免同时启用。方向补光可以在主光前或后添加。开启阴影时只让一盏可见方向光投影。补光与点光、聚光共用 8 个局部光槽。详见[方向光与阴影](../three/README.md#directional-lights-and-shadows)。
- `intensity: 0.85` 控制环境照度。`environment` 可传自己的 [RGBA8 环境纹理](../three/PBR.md)，设置 `mapping = T.EquirectangularReflectionMapping`。组件只释放自制环境图，卸载会恢复原来的场景环境图和照度。外部纹理由调用方管理。

## 粒子

`new ParticleEmitter(root, { rate: 30, capacity: 96 })` 每秒产生 30 颗粒子，最多存活 96 颗。每个固定步调用一次 `update(delta)`，时间单位为秒。改变 `emitter.position` 只移动后续发射点，适用于拖尾。坐标相对构造时的 `root`，若传入移动中的物体，所有粒子会跟随它。

- `burst(origin, count)` 默认在发射点生成 24 颗，返回实际生成数。连续发射和爆发共用一个实例池。默认容量 128，可选 1 到 8192，满时丢弃多余请求。
- `rate = 0` 停止连续发射，已有粒子继续运动。`count` 是当前存活数，`clear()` 立即清空池，后续可以复用。
- 默认 `size: 0.095`、`lifetime: 1`、`speed: 3`、`lift: 1`、`gravity: -4` 分别控制初始半径、寿命、径向速度、额外向上速度和竖直加速度。`seed` 用独立整数种子控制复现。粒子为加色八面体，TS 更新运动，单个 `InstancedMesh` 提交。

## 调色

`game.postProcess = level.own(new ColorGrade({ saturation: 0.6, vignette: 0.25 }))` 先将场景和面板渲染到全尺寸半浮点纹理，再用一个全屏着色器调整饱和度、边缘亮度并转到 sRGB。默认饱和度 1、暗角 0.35。暗角范围 0 到 1。设置 `enabled = false` 恢复默认直出。开启时 `renderer.info.tide` 描述最后一个全屏 pass，`passDraws` 为 1。当前会同时影响 HUD，增加一次全屏绘制和一张带深度的颜色目标。此路径针对 Game 自带的 TideRenderer 主画面。

上述组件都能通过 `level.own(...)` 在离开时释放。关卡外自行创建的组件需手动调用 `dispose()`。现阶段验证 Web 与 macOS，移动真机另行验收。

## 阳光、天空和雾

`SkyDome` 画出从天顶经地平线延伸到地面的渐变，支持透视相机。将它直接挂在没有变换的游戏场景上。跟随角色的相机移动后，调用 `sky.update(camera)`，让天空保持在视野远端。灯光独立设置，已有 `StudioLighting` 或 `Atmosphere` 可以保留。越过相机远裁面的物体通常不可见，建议将场景内容控制在 `camera.far` 的 90% 以内。

```ts
import * as T from '@tide3d/three';
import { Bloom, SkyDome } from '@tide3d/engine';

// 在关卡构造函数内使用。camera 是游戏的透视相机。
const sky = level.own(new SkyDome(game.scene, camera, {
  zenith: 0x20103c, horizon: 0xff835c
}));
level.onTick(() => sky.update(camera));
level.onInput('interact', () => sky.setColors(0x10103c, 0x454588));
const mist = new T.FogExp2(0xb2768b, 0.025);
game.scene.fog = mist;
level.onLeave(() => {
  if (game.scene.fog === mist) game.scene.fog = null;
});

game.postProcess = level.own(new Bloom({ strength: 1.2, threshold: 0.65 }));
```

- `setColors(zenith, horizon, ground?)` 复用一张 1 × 256 的 sRGB 纹理。渐变上下端位于球顶和球底。朝阳、星辰和云层可另用网格绘制。这个组件没有天体运动、大气散射或环境照明模型。
- 场景雾沿用 `T.FogExp2(color,density)` 或 `T.Fog(color,near,far)`。设置 `material.fog = false` 可单独豁免某个物体，天空默认豁免。`Scene` 的雾请由调用方管理。带雾的后处理场景应有可见的标准材质网格，使相机目标走带光照的世界管线。仅基础材质和自定义着色器的离屏快捷路径不计算雾。

## 曝光和高光

例如在游戏启动后响应画质开关。`game.renderer` 在默认窗口启动时创建，纯逻辑宿主可不提供渲染器。

```ts
import * as T from '@tide3d/three';
import { Bloom } from '@tide3d/engine';

const renderer = game.renderer;
if (renderer) {
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  game.postProcess = level.own(new Bloom({ threshold: 1, strength: 0.75 }));
}
```

- 默认 `T.NoToneMapping`。直接绘制时，ACES 在线性颜色上执行，单个材质可用 `toneMapped: false` 跳过。普通相机渲染目标保留线性颜色，依赖超亮值时请选择半浮点目标。自定义离屏管线以前若依赖提前映射的图像，需要在最终输出时执行转换。
- `Bloom` 先保留线性 HDR、提取亮部、模糊并相加，最终输出可选 ACES、Neutral 或不做色调映射，再执行一次 sRGB 转换。`toneMappingExposure` 可以为 0，改曝光不改变提取阈值。`ColorGrade` 在颜色调整后执行同一输出转换，写回离屏目标时保留线性结果。
- 全屏变换不会保留各个材质的 `toneMapped` 标记。`Bloom` 的游戏 HUD 最后叠加，`ColorGrade` 则会连同 HUD 一起处理。这是内部 HDR 运算，屏幕输出仍为 sRGB。未实现 HDR 显示器输出、自动曝光或任意 three.js 后处理链。
- 在[灯影水门](../../examples/glow-lab/README.md)按 T 切换档位。[色块回归](../../tools/three/reference/hdr-output.mjs)用相同的发光材质对照 three.js r188 的 WebGLRenderer。

## 泛光

`new Bloom()` 提供五次绘制。世界先绘入全分辨率 RGBA16F 目标，提取亮部到宽高各为四分之一的缓冲区，用两个低分辨率目标轮换执行横向、纵向高斯模糊，最后叠回世界并转到 sRGB。HUD 在最终合成阶段绘制，白色文字和按钮不会发光。`renderer.info.tide.passDraws` 仅描述最后一次绘制中的调用数。

| 属性 | 默认值 | 用法 |
| --- | --- | --- |
| `threshold` | 0.7 | 非负数。在离屏图像的线性空间，超过此值的最亮颜色通道决定提取比例。高于 1 只保留超亮部分 |
| `strength` | 1.1 | 非负数。控制模糊图叠加量 |
| `radius` | 1 | 正数。模糊标准差约为目标高度的 1% 乘以该数值，上限为低分辨率缓冲区的 10 个像素。可从 0.8 到 1.6 开始尝试 |
| `enabled` | true | 设为 false 时直接绘制世界和 UI，跳过全部泛光步骤 |

试着给灯泡设置 `new T.MeshStandardMaterial({ color: 0, emissive: 0xff9b32, emissiveIntensity: 2, toneMapped: false })`。泛光只根据图像亮度扩散，照亮周围物体还需场景灯光。当前 `Game.postProcess` 一次选择 `Bloom` 或 `ColorGrade`，泛光只用于主画布。切换时用 `level.own` 或 `dispose()` 管理目标。相较直接渲染，会额外使用一张全尺寸的半浮点颜色纹理及深度缓冲、两张低分辨率颜色纹理和四次全屏图元绘制。在移动设备上的开销尚未测量。见[灯影水门](../../examples/glow-lab/README.md)。

## 水平面实时反射

`PlanarReflection` 可以直接用于已有透视相机与水平路面、水池。把矩形放在路面略上方，保证深度可区分。路面原有的颜色、法线和粗糙度仍由材质决定。

```ts
import * as T from '@tide3d/three';
import { PlanarReflection } from '@tide3d/engine';

renderer.shadowMap.enabled = true;
renderer.toneMapping = T.ACESFilmicToneMapping;
const floor = new PlanarReflection({
  center: [0, 0.002, 0], width: 15.6, depth: 60, strength: 0.36,
});

renderer.setAnimationLoop(() => floor.render(renderer, scene, camera));
```

使用 Game 时也可设置 `game.postProcess = floor` 并沿用游戏循环。`position` 可以直接移动，`strength` 取 0 到 1，`enabled = false` 会绕过效果。`scale` 控制倒影的宽高相对画布的比例，默认 0.5，可设为大于 0 且不超过 1 的数。离场时调用 `floor.dispose()`。示例见[弧光试车道](../../examples/apex-drive/main.ts)。

每帧镜像相机按水平面裁剪，主相机与镜像相机分别渲染到线性半精度目标。额外绘制全分辨率深度遮挡遮罩，最后用五次采样柔化倒影，在颜色合成后执行输出变换。相机低于镜面或没有有效反射视域时走普通渲染。支持单个水平矩形、透视相机、原始材质和画布或半浮点颜色目标。直接加入合成器时复用当前颜色，输出到下一个线性目标。遮罩临时替换可见网格的材质，按写深度的实体遮挡，未实现透明多层、镂空贴图或材质分组的精确遮挡。该通道需要重复遍历和绘制场景。车辆曲面高光仍来自 [PBR 环境反射](../three/PBR.md)。

## three.js 多 Pass 后处理

在自行管理渲染循环的场景里，沿用 three.js 的三个步骤。Tide3D 游戏打包器也识别对应的 `three/addons/postprocessing/` 导入，TS 可以直接从下列入口取得类型。

```ts
import { EffectComposer, RenderPass, UnrealBloomPass, OutputPass } from '@tide3d/engine/composer';

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const glow = new UnrealBloomPass(undefined, 1, 0.5, 0.8);
composer.addPass(glow);
composer.addPass(new OutputPass());
renderer.setAnimationLoop(() => composer.render());
```

`strength` 控制强度，`radius` 在 0 到 1 之间混合各层权重，`threshold` 以线性亮度筛选光源。五层半浮点纹理从画布的一半依次缩小到 1/32，水平与垂直分开模糊。五层分别按 r188 的有限高斯核取样，在半分辨率合成后上采样，叠加至线性场景。相邻的 `OutputPass` 可合并到最后一次绘制。设 `glow.enabled = false` 可以在相同曝光下对照效果。退出时停止循环并调用 `composer.dispose()`。

可用 `glow.bloomTintColors[0].set(1, 0.7, 0.4)` 给最小范围的光晕加暖色，数组中的五个 `Vector3` 默认都是白色。`renderer.toneMapping` 可选 `T.ACESFilmicToneMapping`、`T.NeutralToneMapping` 或 `T.NoToneMapping`。曝光只在有色调映射时生效。合成器默认创建单采样离屏目标，画布的 `antialias` 不会改变离屏目标。需要 4× MSAA 时向合成器传入 `new T.WebGLRenderTarget(w, h, { type: T.HalfFloatType, samples: 4 })`。

`RenderPass` 放在最前。显示到画布通常以 `OutputPass` 完成色调映射和编码。Sobel 等自行输出显示值的 `ShaderPass` 也可以作为最后一步，此时不会自动执行输出变换。在线性色彩阶段可插入和重排 `ShaderPass`、`UnrealBloomPass` 和 `AfterimagePass`，在输出变换之后可以做 FXAA。`ShaderPass` 接收含 `uniforms`、`fragmentShader` 和可选 `vertexShader` 的着色器定义或现有 `ShaderMaterial`，默认输入采样器名为 `tDiffuse`。

```ts
import { ShaderPass, FXAAPass } from '@tide3d/engine/composer';

const grade = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, gain: { value: 1.1 } },
  fragmentShader: `varying vec2 vUv;
    uniform sampler2D tDiffuse;
    uniform float gain;
    void main() {
      vec4 p = texture2D(tDiffuse, vUv);
      gl_FragColor = vec4(p.rgb * gain, p.a);
    }`,
});
composer.insertPass(grade, 1);
composer.addPass(new FXAAPass());
```

时间残影保存在两张交替读写的半浮点纹理里。以下代码接在上面的 `RenderPass` 后，放在输出变换之前。

```ts
import { AfterimagePass } from '@tide3d/engine/composer';

const trail = new AfterimagePass(0.96);
composer.insertPass(trail, 1);
```

`trail.damp` 取值 0 到 1，按渲染帧衰减。禁用后保留历史帧，切换镜头时调用 `trail.reset()`。改变尺寸会丢弃历史。需要提前释放两张纹理时用 `trail.disposeHistory()`，下次绘制自动重建。退出时单独调用 `trail.dispose()`。

`enabled = false` 会跳过该步骤。`removePass(pass)` 解除挂载，独立的 Pass 由作者 `dispose()`。合成器复用两张颜色附件，`renderToScreen = false` 时从 `composer.readBuffer.texture` 获取最后的结果。未指定尺寸时跟随画布，`setSize` 接收逻辑像素。绘制失败也会恢复调用前的渲染目标。

每条颜色链以一个主场景开始。用 `CameraLayerPass(scene, camera)` 叠加独立相机的不透明前景，前景按自身的深度判断覆盖，不与主场景互相遮挡。自定义单色目标交给合成器管理。参数含 `depthTexture` 时只使用尺寸、类型和采样数创建内部颜色附件，不输出或采样深度。FXAA 用短距离方向采样近似，尚未实现遮罩、覆盖材质和任意外部 Pass。使用 Game 和 HUD 的项目仍可选上面的单尺度 `Bloom`。两种方式的半径和强度不能直接换算。参见[官方示例对照](../../tools/three/official/README.md)。

### 按焦距虚化

```ts
import { EffectComposer, RenderPass, BokehPass, OutputPass } from '@tide3d/engine/composer';

const composer = new EffectComposer(renderer);
const lens = new BokehPass(scene, camera, { focus: 10, aperture: 0.002, maxblur: 0.04 });
composer.addPass(new RenderPass(scene, camera));
composer.addPass(lens);
composer.addPass(new OutputPass());
renderer.setAnimationLoop(() => composer.render());
```

`lens.uniforms.focus.value` 是沿相机视线的距离，`aperture` 控制离焦程度，`maxblur` 限制采样范围。零光圈保留输入颜色。散景使用 41 点采样。散景可放在其它线性颜色步骤后面，使用同一透视相机和线性半浮点目标。远裁面须在 65504 以内。只有散景需要深度且它紧跟主场景时，合成器把距离写入主颜色的 A 通道。此路径要求不透明且写入深度的材质，MSAA 解析时前景轮廓可能串色。与反射、环境遮蔽组合时单独读取不透明表面的距离，颜色步骤写入的透明度不会改变焦距。退出时释放自建 Pass 和合成器。

### 共用反射、环境遮蔽和景深的相机数据

```ts
import * as T from '@tide3d/three/webgpu';
import { ColorGrade } from '@tide3d/engine';
import {
  EffectComposer, RenderPass, GTAOPass, BokehPass, UnrealBloomPass, OutputPass,
} from '@tide3d/engine/composer';

const composer = new EffectComposer(renderer);
const world = new RenderPass(scene, camera);
const reflection = T.ssr(T.pass(scene, camera));
reflection.maxDistance.value = 12;
world.pipeline = new T.RenderPipeline(renderer, reflection);
composer.addPass(world);
composer.addPass(new GTAOPass(scene, camera, { radius: 1.2, thickness: 1, scale: 1 }));
composer.addPass(new BokehPass(scene, camera, { focus: 8, aperture: 0.001 }));
composer.addPass(new UnrealBloomPass(undefined, 0.18, 0.45, 1.1));
composer.addPass(new ColorGrade({ saturation: 0.91, vignette: 0.3 }));
composer.addPass(new OutputPass());
renderer.setAnimationLoop(() => composer.render());
```

`GTAOPass` 需要居中的透视相机。半径和厚度用场景单位，默认分别为 0.25 和 1，`scale` 默认 1，设置为 0 时保留原亮度。三组切面各向两边取六步，随后按深度水平和垂直降噪，遮蔽乘在线性场景颜色上，也会减弱直射光和自发光。当前使用固定采样抖动。用 `enabled = false` 跳过整个步骤。

自定义 `ShaderPass` 可通过 `{ value: null }` 申请 `tViewDepth` 或 `tNormalMaterial`。前者 A 通道是正观察距离，背景为 65504。后者 RG 是八面体编码的视空间法线，B 是金属度，A 是粗糙度。先排除背景再解码。绘制结束或抛错后自动解除绑定。调用方预先绑定的纹理保留原值。附件只在本帧有效。详见[工业场景对照](../../docs/alpha-2-industrial.zh-CN.md)。

屏幕空间反射使用 [WebGPU 入口](../three/README.md#screen-space-reflections)的 `ssr(pass(scene, camera))`。把 `new T.RenderPipeline(renderer, T.ssr(T.pass(scene, camera)))` 赋给首个 `RenderPass` 的 `pipeline`。使用相同渲染器、场景和相机。合成器可以复用反射的深度、法线材质和运动输入。由调用方释放管线。

### 高画质相机效果

从 `@tide3d/engine/composer` 导入 `VolumetricFog`、`LocalProbePass`、`TemporalAAPass`、`MotionBlurPass`、`AutoExposurePass` 和 `FilmPass`，按需加入。`FilmPass` 紧邻 `OutputPass` 之前，负责 AgX 和 ACES 混合色调映射（`acesMix` 默认为 0，使用 AgX），后续只执行显示编码。相机输入要求线性半浮点目标和透视相机，远裁面不超过 65504。

`ShaderPass` 中值为 `null` 的 `tViewDepth`、`tNormalMaterial` 和 `tVelocity` 按需绑定，绘制后恢复。`tViewDepth.a` 保存观察距离。`tVelocity.xy` 是当前 UV 减上一帧 UV，Z 为前一帧距离，负数表示无效，W 为当前距离。检查 `composer.motionFallback` 判断物体运动是否回退到相机运动。

切镜时调用 `composer.resetHistory()`。更换相机、场景、活动步骤或分辨率时自动丢弃相机历史。`composer.render(dt)` 以秒接收时间，`composer.dynamicResolution` 仅对跟随画布尺寸的合成器生效。参见[能力与边界](../../docs/alpha-2-cinematic.zh-CN.md)和[子午仪示例](../../examples/cinematic-lab/README.md)。
