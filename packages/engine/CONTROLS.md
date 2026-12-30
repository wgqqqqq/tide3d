# 移动、视角与关卡资源

Alpha-2 第七轮。一个手指控制移动，另一个拖动视角，同时可以按住攻击、点按跳跃。桌面用方向键或 WASD 移动、鼠标主键拖动视角、F 攻击、空格跳跃。载具游戏也可以用同一套按钮持续加速，松手时停止。

## 在同一关卡中组合操作

下面的 TS 示例使用一个方块、地面和短音效。把 WAV 文件放在入口旁边，名字改为 `shot.wav`。按 R 重开，或点按右下角的 R 按钮。示例用角色变色和音效表示开火。完整玩法见[天穹突袭](../../examples/skybreak/main.ts)。

```ts
import * as THREE from '@tide3d/three';
import { Game, GamePanel, levels, physics, audio, ui } from '@tide3d/engine';
import shot from './shot.wav';

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, 1.6, 0.1, 80);
const game = new Game({
  systems: [levels, physics, audio, ui],
  scene, camera, touch: true, panelInput: true, look: true,
  keys: { KeyW: 'up', KeyA: 'left', KeyS: 'down', KeyD: 'right', KeyF: 'attack' },
});

game.levels.add('yard', (level) => {
  const ground = new THREE.Mesh(
    level.own(new THREE.BoxGeometry(32, 1, 32)),
    level.own(new THREE.MeshBasicMaterial({ color: 0x283a5c })),
  );
  ground.position.y = -0.5;
  const suit = level.own(new THREE.MeshBasicMaterial({ color: 0x42e6c9 }));
  const hero = new THREE.Mesh(level.own(new THREE.BoxGeometry(0.7, 1.8, 0.7)), suit);
  hero.position.y = 0.9;
  level.add(ground, hero);
  level.body(ground, { type: 'static' });
  const body = level.character(hero, { height: 1.8, radius: 0.35 });

  const buttons = new GamePanel(284, 64)
    .button('jump', 0, 0, 100, 64, { label: 'JUMP', background: 0x234663 })
    .button('attack', 108, 0, 100, 64, { label: 'FIRE', background: 0x862a34, hold: true })
    .button('restart', 216, 0, 68, 64, { label: 'R', background: 0x234663 });
  level.mount(buttons, { x: 0.57, y: 0.8, width: 0.4, height: 0.14 });
  level.sound('shot', shot, { volume: 0.5 });

  let yaw = 0, height = 3, nextShot = 0;
  function fire(tick: number) {
    if (tick < nextShot) return;
    nextShot = tick + 12;
    suit.color.setHex(0xffb422);
    game.audio.play('shot');
  }
  level.onInput('attack', ({ tick }) => fire(tick));
  level.onRelease('attack', () => suit.color.setHex(0x42e6c9));
  level.onInput('jump', () => body.jump());
  level.onInput('restart', () => game.levels.go('yard'));
  level.onTick(({ tick }) => {
    if (game.input.held('attack')) fire(tick);
    const [dx, dy] = game.input.look();
    yaw -= dx * Math.PI * 2;
    height = THREE.MathUtils.clamp(height + dy * 5, 1, 6);
    const [x, z] = game.input.axis();
    const c = Math.cos(yaw), s = Math.sin(yaw);
    body.walk([x * c + z * s, z * c - x * s]);
  });
  level.afterStep(() => {
    camera.position.copy(hero.position).add(new THREE.Vector3(5 * Math.sin(yaw), height, 5 * Math.cos(yaw)));
    camera.lookAt(hero.position);
  });
});
game.levels.go('yard');
game.start();
```

## 根据画面比例摆放按钮

安装 `ui` 并启用 `panelInput: true` 后，可以接收宿主送来的面板点击和触摸。`touch: true` 用于按钮以外的默认移动与交互手势。只有面板的场景可以省略 `touch`。`look: true` 则启用拖动视角。

以下代码假设已启用 `panelInput: true`，且在关卡构建函数中持有 `level` 和 `game`。使用 [Input Lab](../../examples/input-lab/README.md) 可以同时观察按住、取消、恢复和拖动。

```ts
const pad = new GamePanel(280, 130).button('pulse', 0, 0, 280, 130, {
  label: 'PULSE', hold: true, background: 0x16747e, scale: 4,
});
level.mount(pad, { anchor: 'bottom-right', width: 0.22, margin: 0.04 });
level.inspect('controls', () => ({
  bounds: game.ui.bounds(pad) ?? null,
  active: game.input.held('pulse'),
}));
```

- `width` 是目标宽度占画布的比例，范围为 (0, 1]。SDK 按面板原始宽高比确定高度。若边距内空间不足，则等比缩小。按键热区和显示共用同一矩形。
- `anchor` 支持 `top-left`、`top`、`top-right`、`left`、`center`、`right`、`bottom-left`、`bottom`、`bottom-right`。边距以内的空间决定锚点位置，中央对齐也会考虑不对称边距。
- `margin` 默认 0，按视口短边的比例计算。数值应用于四边，也可写 `margin: { right: 0.04, bottom: 0.06 }`，未指定的边为 0。各边非负，左右之和、上下之和都必须小于 1。这是手动预留，尚未接入设备安全区域。
- `game.ui.bounds(panel)` 返回最近布局的 `{ x, y, width, height }` 副本，左上角为原点，均为画布比例。锚定面板在首次绘制前、卸载后返回 `undefined`，此时不能命中。重排不会取消已按住的手指。
- 布局从绘制时的相机投影获取比例。Web 默认以实际画布为准，原生使用扩展后的全屏投影。自定义渲染器需让相机投影与画布比例一致。多个面板独立定位，重叠时后挂载的按钮优先。
- 需要拉伸面板时沿用 `{ x, y, width, height }`。锚点布局仅用于 `level.mount` 和 `game.ui.mount`，不能同时传固定坐标或高度。底层 `panel.overlay` 与 `panel.hitViewport` 仍接收归一化固定矩形。

## 输入何时生效

| 接口 | 行为 |
| --- | --- |
| `game.input.axis()` | 返回方向动作组成的 `[x,z]`。右为正 X，上为负 Z。相反方向抵消，斜向长度归一到 1，静止返回 `[0,0]`。左半屏拖动以按下位置为原点，单轴偏移超过视口该轴的 4% 时触发对应方向。 |
| `game.input.look()` | 返回本模拟步累计的 `[dx,dy]`。水平距离除以视口宽，竖直距离除以视口高，向右、向下为正。每步可读多次，未发生移动时为零。渲染帧未执行模拟步时保留增量，补跑多步时只应用一次。无需再乘 `delta`。 |
| `level.onInput(action, fn)` | 第一个来源按下时触发一次。普通按钮按下即排入同一步的一次按下和释放，快速点按也能触发。 |
| `game.input.held(action)` | 在固定步读取持续状态。按钮加 `{ hold: true }` 后保持到松手或取消。多个键和手指可以同时按住同一动作，最后一个来源离开才释放。 |
| `level.onRelease(action, fn)` | 最后一个来源释放时收到 `{ tick, action, pressed: false, cancelled }`。正常松手时 `cancelled` 为 `false`。指针取消、丢失捕获或失焦时为 `true`，可用来放弃蓄力。 |

- `panelInput: true` 时，按下处的最上层按钮优先。手指滑出原按钮仍归原按钮。按钮可以省略 `label`，用自绘图形。未命中按钮的触点中，左区和右区各接收一根控制手指。拖过屏幕中线不会换角色。
- `touch: true` 保留原有的左侧方向和右侧 `interact`。打开 `look: true` 后右侧改为视角，仍可用 E 或面板按钮触发 `interact`。桌面启用视角时可从任一侧用鼠标主键拖动。Web 按画布显示区域换算坐标，原生触摸使用整块显示表面。
- 宿主输入排到下一个固定步。失焦、页面隐藏或触发 pagehide 时丢弃未消费的宿主动作和视角增量，下一步取消已按住的宿主输入。页面隐藏期间忽略键盘和浏览器指针事件。脚本的 `game.input.set()` 和显式回放独立，脚本应成对提交按下和释放。已有动作回放格式只记录布尔边沿，视角拖动由宿主事件驱动。

## 谁负责清理

- `level.mount(panel, bounds)` 接管面板。离开、同关重开、构建失败回滚时自动卸载并调用 `dispose()`。旧面板的按住状态及待处理事件随之失效。若面板要跨关复用，改用 `game.ui.mount()`，自行卸载和销毁。
- `level.sound(name, wav, { volume })` 为 `game.audio.play()` 和 `playAt()` 临时注册短 WAV。关卡结束后停止这份音效的声音并恢复同名的外层定义。Web 停止对应的音源，原生混音器在下一音频块剔除这些声音，已经送入设备缓冲区的采样仍可能播放。全局 `game.audio.load()`、合成音和 `sustain()` 由调用方管理。
- `level.mount`、`level.sound`、`level.onInput`、`level.onRelease` 和 `level.onTick` 均返回可提前调用的清理函数。跨关订阅可用 `game.input.on` 和 `game.input.onRelease`。要显式退出当前关卡用 `game.levels.clear()`。`game.stop()` 停止宿主监听、音频和呈现，保留游戏状态供再次启动。

## 复验

在仓库根目录执行，Node 测试需要已构建的 `target/tide3d-three` 和原生适配器的 npm 依赖。

```sh
node --test packages/engine/{controls.test,sample.test,level-scope.test,ui.test,test}.mjs
node tools/three/native/document-test.mjs
node tools/three/reference/input-lab.mjs all
cargo test --locked -p tide3d-js --lib -- audio:: native_host_dispatches
cargo check --locked -p tide3d-js --bin tide-view
```

Node 使用 Wasm 模拟、原生宿主 JS 适配器和模拟画布事件。Rust 测试覆盖 QuickJS 事件分发、音效撤销和混音。真实窗口、手机多指、后台切换与扬声器输出需要分别验证。
