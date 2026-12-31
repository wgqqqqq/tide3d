# 港城资产库

[港湾疾驰](../tide-city/)和[展厅](main.ts)从同一批构造函数生成模型。下一个 Tide3D 项目可以只引用 [index.ts](index.ts)，无需引入计时、车流、赛道或网页菜单。每次调用返回独立的场景节点。尺寸以米为单位，Y 轴朝上，车辆面向 −Z。静态物体的原点位于底面中心，车辆原点位于地面上的车轴中点附近。

## 在新场景放一辆货车和一台吊机

```ts
import { assets, measure } from '../harbor-kit';

const crane = assets.crane();
crane.root.position.set(25, 0, -20);
const truck = assets.truck(0x195c71);
truck.root.position.set(3, 0, -10);
scene.add(crane.root, truck.root);
const bounds = measure(crane.root);
truck.update(10, true, 0);
```

车辆的 `update` 接收累计行驶米数、刹车状态、前轮转角（弧度）。跑车还能传入车身侧倾和俯仰。用 `paint.color.setHex(...)` 单独换漆。视觉包围盒用 `measure` 获取，排除车底的透明阴影，适合放置和验收时使用。行车碰撞使用 [bounds.mjs](bounds.mjs) 内的半宽和半长，以覆盖本关允许的转角。换车、加装饰或放宽转角后需要复核。

| 用途 | 入口 | 可选变化 |
| --- | --- | --- |
| 车辆 | sedan、truck、coupe | 车色、轮转、刹车、前轮转向 |
| 港区 | crane、ship、container | 集装箱传 0 至 5 选择配色 |
| 基建 | bridge、gantry、lamp | gantry(false) 打开右侧车道指示 |
| 街区 | arcade、tower | 店面传入非负整数选择样式，楼宇可设高度、宽度 |
| 地面 | asphalt | 带标线的 9 米方形路面 |

铺整条街时可参考 [port.ts](../tide-city/port.ts)，用 [architecture.ts](architecture.ts) 的构件按同一批材质组装。可单独调用 [surfaces.ts](surfaces.ts) 的湿沥青、锈蚀和车轮水雾，以及 [sky.ts](sky.ts) 的云层与暮色。环境贴图来源见[说明](../tide-city/CREDITS.md)。

## 验收

在仓库根目录按[游戏说明](../tide-city/README.md)准备 SDK 后运行以下命令。

```sh
node tools/three/sdk-usage.mjs tide-city harbor-kit
node examples/harbor-kit/verify-bounds.mjs
node examples/tide-city/pack.mjs
node examples/harbor-kit/check.mjs
TIDE_FRAME_LIMIT=4 cargo tide play examples/harbor-kit/main.ts --platform macos
```

展厅网页可拖动旋转、滚轮或双指缩放、换车漆、自动旋转。原生预览可用左右键切换，R 恢复视角。当前交付为仓库内的程序化资产，依赖 Tide3D 和相邻示例。此处没有引入新的引擎接口，也没有验证 Alpha-3 的按需加载或跨区驻留。
