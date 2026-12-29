# 灯光、粒子与调色

在 `@tide3d/three` 的场景中直接使用标准网格和材质。`@tide3d/engine` 提供三个可选组件。下面的函数可放在关卡构造回调中，角色和地面由游戏提供。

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
- `light.sun` 和 `light.sky` 是标准 three.js 灯光。运行时可切换 `light.sun.castShadow` 和 `light.environmentEnabled`。当前场景支持一套平行光和朝上半球光，避免与 `Atmosphere` 或手动添加的同类灯光并用。
- `intensity: 0.85` 控制环境照度。`environment` 可传自己的 [RGBA8 环境纹理](../three/PBR.md)，设置 `mapping = T.EquirectangularReflectionMapping`。组件只释放自制环境图，卸载会恢复原来的场景环境图和照度。外部纹理由调用方管理。

## 粒子

`new ParticleEmitter(root, { rate: 30, capacity: 96 })` 每秒产生 30 颗粒子，最多存活 96 颗。每个固定步调用一次 `update(delta)`，时间单位为秒。改变 `emitter.position` 只移动后续发射点，适用于拖尾。坐标相对构造时的 `root`，若传入移动中的物体，所有粒子会跟随它。

- `burst(origin, count)` 默认在发射点生成 24 颗，返回实际生成数。连续发射和爆发共用一个实例池。默认容量 128，可选 1 到 8192，满时丢弃多余请求。
- `rate = 0` 停止连续发射，已有粒子继续运动。`count` 是当前存活数，`clear()` 立即清空池，后续可以复用。
- 默认 `size: 0.095`、`lifetime: 1`、`speed: 3`、`lift: 1`、`gravity: -4` 分别控制初始半径、寿命、径向速度、额外向上速度和竖直加速度。`seed` 用独立整数种子控制复现。粒子为加色八面体，TS 更新运动，单个 `InstancedMesh` 提交。

## 调色

`game.postProcess = level.own(new ColorGrade({ saturation: 0.6, vignette: 0.25 }))` 先将场景和面板渲染到全尺寸半浮点纹理，再用一个全屏着色器调整饱和度、边缘亮度并转到 sRGB。默认饱和度 1、暗角 0.35。暗角范围 0 到 1。设置 `enabled = false` 恢复默认直出。开启时 `renderer.info.tide` 描述最后一个全屏 pass，`passDraws` 为 1。当前会同时影响 HUD，增加一次全屏绘制和一张带深度的颜色目标。此路径针对 Game 自带的 TideRenderer 主画面。

上述组件都能通过 `level.own(...)` 在离开时释放。关卡外自行创建的组件需手动调用 `dispose()`。现阶段验证 Web 与 macOS，移动真机另行验收。
