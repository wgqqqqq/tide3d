# 程序化地形、植被、建筑与天气

用 `ProceduralWorld` 把一块地形、松林、码头和阵雨挂在同一个 three.js 节点上。下面的函数放在已布光的关卡中调用。运输模拟与画面共用同一个封航状态，恢复存档时雨丝也会定位到相应时刻。

```ts
import { ProceduralWorld, type Level } from '@tide3d/engine';
import { addSettlement } from '@tide3d/engine/kits';

function harbor(level: Level) {
  const world = level.own(new ProceduralWorld(level.root, { seed: 42 }));
  const ridge = world.terrain({
    center: [0, -1, -16], size: [40, 24], height: 9, island: true,
    colors: [0x203f3d, 0x63a77d],
  });
  world.grove(ridge, { count: 120, style: 'pine', minimumY: 0 });
  const dock = world.terrain({ size: [20, 8], height: 0.25 });
  world.district(dock, { rows: 2, columns: 5, height: 3, light: 0xffb45a });

  const rain = world.weather({ type: 'rain', size: [40, 12, 32], count: 600 });
  const port = addSettlement(level, 'harbor');
  level.onTick(() => {
    const { tick, blocked } = port.stats;
    rain.update(tick, blocked);
  });
  return port;
}
```

在游戏事件中调用返回对象的 `closeFor(600)` 即可从下一模拟步开始封航 10 秒。`addSettlement` 会自动推进模拟。换成 `style: 'cactus'` 和 `type: 'dust'` 可用于荒漠。见[夜港风暴](../../examples/nightport/storm.ts)和[峡谷前哨](../../examples/outpost/landscape.ts)。

## 放置与查询

- `new ProceduralWorld(root, { seed })` 接受任意 `Object3D`，种子为 0 到 4294967295 的整数，默认 1。地形、植被、建筑和天气分别使用独立随机序列。改变植被数量不会移动建筑或改变雨丝轨迹。
- `terrain({ center, size, height, segments, colors, island })` 在根节点局部坐标内生成网格。`center` 为底面中心，`size` 是 XZ 尺寸，`height` 控制最大起伏。每轴分段数默认 32，范围 2 到 256。`colors` 从低到高渐变，`island: true` 将边缘降至底面。不同位置的区块独立生成，接缝没有连续性保证。
- `patch.heightAt(x, z)` 按实际网格三角形插值返回局部 Y 坐标，支持边界，超出区块时抛出 `RangeError`。`patch.mesh` 可供拾取或调整材质参数。要移动整片景物，请移动根节点，单独变换地形网格会让高度查询和植被偏离表面。
- `grove(patch, { count, height, style, color, minimumY })` 支持松树和仙人掌。`count` 为 1 到 16384 个候选点，跳过低于 `minimumY` 的位置，返回实际种植数。
- `district(patch, { rows, columns, height, color, light })` 按网格放置楼体、屋顶和灯带，行列各 1 到 64，返回楼栋数。`light` 设置灯带颜色。建议选起伏小的地块。建筑与植被都要求传入同一 `ProceduralWorld` 生成的地形，放置时不检测相交。

## 天气与生命周期

`weather({ type, center, size, count, color })` 在局部范围内创建 1 到 8192 条实例化的雨丝或沙尘，默认 640 条。`center` 为底面中心，`size` 为 XYZ 尺寸，`mesh.position` 可随镜头移动。斜雨会略微越过两侧边界。初始隐藏，`update(tick, active = true)` 接受 60 Hz 的绝对模拟步数，必须为非负安全整数。可以跳步或回放。传 `false` 隐藏并跳过实例矩阵更新。

地形与地物由 JS 在创建时生成，天气激活时每次更新的 CPU 工作量与粒子数成正比。组件只创建渲染对象。游戏负责天气规则、灯光、碰撞和导航，需要按区域加载时可配合[区域流送](./STREAMING.md)。`level.own` 在离开关卡时释放组件，独立使用时调用 `world.dispose()`，它会移除自己创建的网格并释放几何、材质和实例资源。

在仓库根目录执行 `node tools/three/build.mjs`，然后运行 `node --test packages/engine/procedural.test.mjs`，可验证地表高度、种子复现、天气回放和资源释放。
