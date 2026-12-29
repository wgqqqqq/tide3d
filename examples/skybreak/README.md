# 天穹突袭 · Skybreak

穿过空岛上的高架桥，击落三架巡逻机，跃过路障，进入青色门。离开地面或失去全部生命后可以重开，通关会保存最佳用时。关卡约十秒可跑完，适合反复试验。

从仓库根目录按[宿主准备说明](../../tools/three/native/README.md)配置环境，然后选一个入口。

```sh
cargo tide play examples/skybreak/main.ts --platform web
cargo tide play examples/skybreak/main.ts --platform macos
```

| 操作 | 键鼠 | 触控 |
| --- | --- | --- |
| 移动 | WASD 或方向键 | 左半屏按住拖动 |
| 转向 | 鼠标拖动 | 右半屏空白区拖动 |
| 镜头回正 | E | CAM RESET |
| 连续攻击 | 按住 F | 按住 FIRE |
| 跳跃 | 空格 | SPACE JUMP |
| 重开 | R | RETRY 或结算按钮 |

按住攻击会自动锁定射程内最近的无人机，每架需要三次命中。眼睛逐渐放大代表它正在蓄力，拉开距离可以打断。先清掉桥两侧的两架，再走到发光圆环中心，平台会自动发车。到对岸后在红色路障前约两步起跳，清掉最后一架，走到门内。

## 从代码开始

[main.ts](main.ts) 组织输入、跟随相机、战斗和通关。[world.ts](world.ts) 定义场景、碰撞体和环境图。[hud.ts](hud.ts) 用关卡自己的面板显示状态并接收按键。角色 GLB 和短音效都在构建时内联，重开复用同一个骨骼模型。

```ts
const hero = level.character(pilot, { speed: 5.6, jumpHeight: 1.36 });
const deck = level.kinematic(platform, { size: [5, 0.56, 4.4] });
level.onInput('jump', () => hero.jump());
level.onTick(({ tick }) => {
  hero.walk(game.input.axis());
  deck.moveTo(0, 1.32, -17.2 + 4 * Math.cos(tick / 60));
});
```

这个独立小例子假设对象已经放好，平台往返运动。实际关卡在玩家登船后才触发单程过渡。行走、接地、支撑与平台带动由 Rust 计算。TS 读取支撑句柄做关卡判断。三维碰撞、视角和按键的约定见[角色物理](../../packages/engine/PHYSICS.md)及[输入与资源生命周期](../../packages/engine/CONTROLS.md)。

角色的骨骼、基础网格和动作来自 [Cesium Man](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CesiumMan)，飞行服和 PBR 图集由 Tide3D 制作。素材说明见 [CREDITS.md](CREDITS.md)。源码中的 [离线制作工具](../../tools/skybreak-suit.mjs) 可用原 GLB 复现角色。只玩游戏无需下载或重新生成素材。

```sh
node tools/three/build.mjs
node tools/skybreak-suit.mjs /path/to/CesiumMan.glb
```

[验收记录和复跑命令](../../docs/alpha-2-skybreak.zh-CN.md)包含 Web、macOS、移动构建及模拟器测量。
