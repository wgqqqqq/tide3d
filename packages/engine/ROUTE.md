# Route · 弧长与沿线布景

`Route` 一次采样 three.js 曲线，移动对象和静态布景共用相同的米制坐标。单位沿用输入曲线。可用于平面或有坡度的道路、轨道和通道。

```ts
import * as T from '@tide3d/three';
import { Route } from '@tide3d/engine/kits';

const path = new T.CatmullRomCurve3([
  new T.Vector3(0, 0, 0), new T.Vector3(0, 2, -8),
  new T.Vector3(12, 2, -8), new T.Vector3(12, 0, 0),
], true);
path.arcLengthDivisions = 1200;
const route = new Route(path, { segments: 512, tangentStep: 0.25 });
const cart = new T.Group();
route.pose(cart, -1.5, 0.8);
const posts = new T.InstancedMesh(new T.BoxGeometry(0.1, 1, 0.1), new T.MeshStandardMaterial(), 32);
const marker = new T.Object3D();
route.each({ count: posts.count }, (f, i) => {
  marker.position.copy(f.point(-2, 0.5));
  marker.rotation.y = f.yaw;
  marker.updateMatrix();
  posts.setMatrixAt(i, marker.matrix);
});
posts.instanceMatrix.needsUpdate = true;
const hit = route.nearest(cart.position);
const nearStart = Math.abs(route.gap(hit.s, 0)) < 2;
```

- `length` 取自 `curve.getLength()`。`segments` 默认 512，`tangentStep` 默认一段的弧长。用 `curve.getPointAt()` 生成等弧长表，之后按段线性插值。长路径和急弯应同时提高原曲线的 `arcLengthDivisions` 与表的分段数。修改控制点后按 three.js 约定调用 `updateArcLengths()`，再新建 Route。
- `closed` 默认跟随曲线，否则为 false。环线两端必须重合。负数、多圈里程在环线上取模，开放路径则截到端点。`gap(a,b)` 是处理两个里程后的 a 减 b，环线取最短有号差，正好半圈时返回负值。可按绝对差筛选邻居。
- `center(s)` 返回中心点，`frame(s)` 返回归一化后的 s、position、单位向量 forward 和 right、弧度 yaw 和 pitch。`point(x,y,z)` 依次沿水平右向、世界上向和负切向偏移。坡上 y 保持竖直。没有水平朝向的竖直段或折返尖点无法定向。`pose(object,s,x,height,slip)` 用 YXZ 顺序将局部 -Z 对准前向，最后一个参数增加偏航。曲线和物体须在同一父坐标系。
- `nearest(point)` 对表中每一条三维线段做投影，返回中心线上的 position、里程 s、带正负的横向 x 和三维距离 distance。等距时取采样顺序靠前的线段。复杂度随分段数线性增长，已知里程的移动物体直接用 `frame` 或 `pose`。
- `each({count,start,span},visit)` 从 start 起沿 span 等距调用 count 次，末端不重复。默认从 0 开始，跨度为全长。回调收到 frame 和从零开始的序号。

执行 `node --test packages/engine/route.test.mjs` 检查斜坡局部坐标、接缝、不同尺度、点投影与布景。运行前需准备好仓库的 `target/tide3d-three`。
