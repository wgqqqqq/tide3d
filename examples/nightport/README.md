# 夜港 · 七号泊位

驶出七号泊位，在灯塔下破障，穿过码头，再倒船回港。船、吊机、窗格、月亮、天空和水面全部由代码生成。无需外部模型或美术贴图。

在仓库根目录用 `cargo tide play examples/nightport/main.ts --platform web` 试玩，原生窗口改为 `--platform macos`。参见[宿主准备](../../tools/three/native/README.md)。原生持久化依赖 `TIDE_SAVE_DIR`，可在启动前执行以下命令。同一目录的多次启动共用进度。

```sh
export TIDE_SAVE_DIR="$HOME/Library/Application Support/Tide3D/Nightport"
```

| 操作 | 结果 |
| --- | --- |
| W / S 或上下方向键 | 前进或倒船。完好护栏会拦船 |
| A / D 或左右方向键 | 横移，限制在航道里 |
| E 或空格 | 驶近护栏后破障，自动保存。离港后倒船返回或重新启动，航道仍开放 |
| F / L | 分别切换照亮 07 卷帘门的探照灯、两岸窗灯 |
| V | 航标依次切换正常遮挡、总通过、永不通过。观察菱形下端和水中倒影 |
| R | 重新布置护栏并覆盖本例进度，回到起点 |

[玩法入口](main.ts)将标准 three.js 对象交给 `Game`。拦截用 `sweepSphere`，只检查已完成的模拟步。`streamCells` 只管理近处设备与护栏，天际线和建筑常驻。`level.persist` 保存破障标志，关卡重建前由 `game.load()` 载入。存档只保留护栏状态，每次都从起点出发。此处仅演示直线航道，船头碰撞使用球体近似。

[建筑与灯光](port.ts)用不同的 `DataTexture` 分别控制底色与窗灯。`emissiveMap` 使用线性遮罩，发光颜色和亮度仍由 `emissive`、`emissiveIntensity` 控制。下例中的 `wall` 和 `mask` 是具有 UV0 的 RGBA8 纹理，`mask` 使用默认的 `DataTexture` 单级最近采样。

```ts
const wallMaterial = new T.MeshStandardMaterial({
  map: wall,
  emissive: 0xffac50,
  emissiveMap: mask,
  emissiveIntensity: 2.3,
});

const lamp = new T.SpotLight(0xffdb9e, 1450, 24, 0.17, 0.42, 2);
lamp.position.set(-6.4, 5.6, -5);
lamp.target.position.set(7.9, 2, -7);
scene.add(lamp, lamp.target);
```

[快艇和航标](skiff.ts)使用标准 `ShaderMaterial.depthFunc`。[海面与天空](tide.ts)在泛光前用镜像相机绘制半分辨率反射，再用波纹扰动采样。反射假设水面水平且相机无横滚，不提供任意平面裁剪、折射或水体模拟。探照灯不投射阴影。

[三端实测与复验](../../docs/alpha-2-nightport.zh-CN.md) · [研发计划](../../docs/engine-plan.zh-CN.md)
