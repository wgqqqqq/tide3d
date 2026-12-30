# 用 JS 或 TS 写一次游戏，跨端原生运行

自 Alpha-2 第三十四轮起，关卡组件按需导入，物理协议与存档外层采用 v2。升级时参阅[接口调整与验证](alpha-2-gameplay-boundaries.zh-CN.md)。

先试[原创开放世界《风灯群岛》](../examples/beacon-isles/README.md)。从三维场景到关卡托管、Rust 寻路、风门联动和读档都用同一份 TS。

[Alpha-2 双端可玩入口、操作和验证边界](playable-games.zh-CN.md) 覆盖求是之城、OX Alpha 和原创样例《云港空邮》。

[架构基线](architecture-rfc-v1.zh-CN.md) · [游戏 SDK](../packages/engine/README.md) · [入门代码](../tools/three/native/starter.js) · [《灯塔值夜人》](../examples/night-watch/main.ts)

Agent 和开发者只写场景与玩法。用 `@tide3d/three` 创建相机、网格和灯光，用 `@tide3d/engine` 给同一批对象加物理、控制和任务。换平台只改运行参数。下面的命令从 Tide3D 仓库根目录开始，只运行可信的本地项目。

可以先从[荷塘跳跳鸭](../examples/puddle-pilot/README.md)看一个完整的单文件跳跃游戏。[试车场](../examples/ramp-yard/main.ts)演示坡面、地面查询与位置音效，[材质实验室](../examples/forge-lab/main.ts)演示法线、粗糙度与金属度贴图。

## 第一个项目

安装稳定版 Rust、Node 22.15+、npm 和 curl，按[宿主准备说明](../tools/three/native/README.md#开始)准备对应平台的工具链。游戏打包器自动获取并校验 three.js r188 所需文件。可运行 `cargo tide starter` 无头查看模板首帧，成功后跳过下面的 npm 安装。

```sh
npm ci --prefix tools/three/native
cargo tide new ../my-game --lang ts
cd ../my-game
npm run play -- --platform desktop
```

选择 `--lang js` 就得到普通 JavaScript 项目。用新目录创建项目，编辑 `main.ts` 或 `main.js`。模板可以用方向键移动、E 跳跃，触屏上左侧拖动、右侧点按。项目用相对路径引用引擎源码，移动项目或引擎后需要更新 `tide.mjs` 和 `package.json`。项目目录下可选运行 `npm install --install-links` 获取编辑器类型声明。启动时 esbuild 去除类型，类型检查另行执行。

```sh
npm run play -- --platform ios
npm run play -- --platform android
npm run play -- --platform web
npm run build -- --platform web
```

| 参数 | 运行路径 | 准备与输出 |
| --- | --- | --- |
| `desktop` | 本机 QuickJS + Rust/wgpu，macOS 为 Metal | 也可在 Mac 指定 `macos`。生成 `tide-view` 和 `game.js`，开发启动器用项目输出目录下的 `saves/`，可设置 `TIDE_SAVE_DIR` |
| `ios` | QuickJS + Rust/Metal | Xcode、libclang、`aarch64-apple-ios-sim` 与已启动的 arm64 iOS 模拟器，输出 `target/mobile/TideGame.app` |
| `android` | QuickJS + Rust/Vulkan | [Android SDK、NDK 和 libclang](mobile.md)、`aarch64-linux-android` 与已启动的 arm64 模拟器，输出 `target/mobile/TideGame-emulator.apk` |
| `web` | 浏览器 JS + Rust/Wasm + WebGPU | [Wasm 工具](runner.md#web-development)、支持 WebGPU 的浏览器。启动时输出本地网址，刷新重打包。构建后的 `web/` 可独立部署到 HTTPS 或 localhost |

移动端启动时自动选择唯一一台匹配的模拟器。多台时用 `SIM` 传 iOS UDID 或 `ANDROID_SERIAL` 传 Android 模拟器序列号。`build` 只构建，`play` 会安装并启动。移动端生成开发包，所有项目共用开发应用 `dev.tide3d.game`，安装新项目会替换上一个开发包。请为每个项目设置独立的 `saveKey`。真机签名和商店发布另行验证。

面向真机打包时，在仓库根目录运行下列命令。它们不安装应用。Android 输出 `target/mobile/TideGame-debug.apk`。iOS 需 `aarch64-apple-ios`，输出 `target/mobile/device/TideGame.app`，还需开发签名和描述文件。打包后自动核对应用标识、游戏脚本、清单与许可。[验收记录](alpha-2-pilot.zh-CN.md)单列实机结果。

```sh
cargo tide build --platform android examples/puddle-pilot/main.ts --device
cargo tide build --platform ios examples/puddle-pilot/main.ts --device
```

## 从一个场景到一个游戏

有了 `scene`、`camera`、`hero` 和 `keeper`，把巡逻和交付写在同一套 Three 对象上。片段假定两个角色已经在场景里。

```ts
import { Game, Goals, levels } from '@tide3d/engine';

const goals = new Goals().add('delivery');
const game = new Game({ scene, camera, systems: [levels], progress: goals, touch: true, saveKey: 'harbor.v2' });
game.actors.add(keeper, {
  path: [[4, 0, 0], [5, 0, 0]],
  speed: 0.7,
  radius: 2,
  onInteract() {
    goals.advance('delivery');
    game.save({ checkpoint: 'pier' });
  },
});
game.input.on('interact', () => game.actors.interact(hero));
game.start();
```

- 用 `game.physics.attach` 给物体挂接物理体，动态物体用 `move`、`teleport` 或 `applyImpulse` 控制。Rust 以固定 60 Hz 积分，`onTick` 处理玩法。
- `game.actors` 支持局部坐标巡逻和就近交互。交互使用[世界位置查询](scene-state.md)。目前按需遍历 JS 场景，提交局部变更，读回全部世界矩阵。巡逻暂不含导航寻路。
- `game.assets.load` 复用加载结果，`spawn` 克隆预制物并共享几何与材质。`release` 和 `clear` 移除缓存引用，资源释放仍由持有者管理。
- 先注册任务，再通过 `game.load()` 恢复计数和业务数据。显式存档不包含 JS 堆。移动端写入应用目录，Web 使用同源 `localStorage`，固定 `PORT` 可让开发服多次启动沿用同一来源。各端独立保存。

## 完整示例与验证范围

在引擎根目录执行以下命令，参数替换为其他平台即可。

```sh
cargo tide play examples/night-watch/main.ts --platform desktop
cargo tide build --platform web examples/night-watch/main.ts
```

[玩法](../examples/night-watch/main.ts)和[港湾场景](../examples/night-watch/harbor.ts)都不需要平台分支。收集栈桥上三颗灯芯，走近右侧巡逻的守塔人，按 E 点亮灯塔。方向键移动，空格跳跃，R 重玩。触屏左侧拖动、右侧点按交付，点亮后再次交互即可重玩。拾取和交付时自动记录进度。

四端开发包核对过同一份 `game.js`。macOS 窗口和两台模拟器均呈现了实时画面。macOS QuickJS 离屏与 Chrome WebGPU 按[同一条路线](../examples/night-watch/route.json)完成拾取、交付、读档、重玩，终点坐标与任务计数一致。Android 模拟器验证了触摸拾取和冷启动读档。iOS 模拟器验证到实时绘制。移动端完整通关、真机触控、应用生命周期、性能和功耗仍待验证。

原生宿主直接运行 QuickJS，通过批量命令接入 Rust，渲染无需 WebView。JS 仍运行脚本逻辑、Three 对象和部分变换，任意 DOM 页面无法直接运行。纯 Rust 项目可用 `cargo tide new ../my-rust-game`，独立于这套脚本宿主。
