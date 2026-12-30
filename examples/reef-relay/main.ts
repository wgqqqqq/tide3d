import * as T from '@tide3d/three';
import { Game, levels, physics, models, audio, ui, GamePanel } from '@tide3d/engine';
import fishBytes from '../data/reef.glb';
import { reef, route } from './reef';

const scene = new T.Scene();
scene.background = new T.Color(0x09435c);
const camera = new T.OrthographicCamera(-9, 9, 5.625, -5.625, 0.1, 80);
camera.position.set(0, 14, 16);
camera.lookAt(0, 0.5, 0);
const game = new Game({
  systems: [levels, physics, models, audio, ui],
  scene,
  camera,
  gravity: 0,
  touch: true,
  panelInput: true,
  saveKey: 'reef-relay.v2',
  keys: { KeyA: 'left', KeyD: 'right', KeyW: 'up', KeyS: 'down' },
});
const title = new GamePanel(646, 100);
const action = new GamePanel(680, 104);
const ink = 0x08293f,
  gold = 0xffcd50,
  mint = 0x80fce3;
game.ui.mount(title, { x: 0.032, y: 0.046, width: 0.44, height: 0.11 });
game.ui.mount(action, { x: 0.27, y: 0.836, width: 0.46, height: 0.12 });

function panel(line: string, button: string, stage: number) {
  title
    .clear()
    .rect(0, 0, 646, 100, ink)
    .rect(0, 0, 9, 100, mint)
    .text('珊瑚中继站', 32, 21, { size: 43, color: 0xfff7e0 })
    .text('REEF   /   01', 296, 34, { size: 22, color: mint });
  for (let i = 0; i < 4; i++) title.rect(471 + i * 39, 37, 26, 26, i < stage ? gold : 0x33607a);
  action
    .clear()
    .rect(0, 0, 680, 104, ink)
    .text(line, 25, 28, { size: 32, maxWidth: 390, color: 0xfff7e0 })
    .button('ping', 435, 10, 235, 84, { label: button, size: 32, background: gold, color: ink });
}

let stage = 0;
let saveError = false;
try {
  const old = game.load<{ stage: number }>();
  if (old && Number.isInteger(old.stage) && old.stage >= 0 && old.stage <= 4) stage = old.stage;
} catch {
  saveError = true;
}
function save() {
  try {
    game.save({ stage });
    saveError = false;
  } catch {
    saveError = true;
  }
}

game.levels.add('lagoon', (level) => {
  const kit = reef(level);
  const { craft, latch, gate } = kit;
  let playing = false,
    ready = false,
    failed = false,
    t = 0,
    dir = 1,
    near = false,
    last = '';
  const [x, z] = route[Math.max(0, stage - 1)];
  craft.position.set(stage ? x : -7, 0.8, stage ? z : 2.7);
  level.add(craft);
  const pilot = level.body(craft, { type: 'dynamic', size: [1.4, 0.95, 0.88] });
  function unlock() {
    gate.visible = false;
    latch.destroy();
  }
  if (stage >= 2) unlock();
  level.inspect('dive', () => ({ stage, playing, ready, near, gate: gate.visible, saveError }));
  panel('正在校准声呐', '准备中', stage);
  level
    .whenReady(game.models.load(fishBytes), (fish) => {
      level.own(fish).play('Swim');
      level.add(fish.scene);
      fish.scene.traverse((obj) => {
        if ((obj as T.Mesh).isMesh) obj.castShadow = true;
      });
      fish.scene.scale.setScalar(0.86);
      level.onTick(() => {
        fish.scene.position.set(1.8 * Math.sin(t * 0.55), 1.32 + 0.18 * Math.sin(t * 2), 0.6);
        fish.scene.rotation.y = 0.1 + 0.45 * Math.cos(t);
      });
      ready = true;
    })
    .catch((error) => {
      failed = true;
      panel('模型加载失败', '请重试', stage);
      console.error(error);
    });
  function ping() {
    if (failed) {
      game.levels.go('lagoon');
      return;
    }
    if (!ready) return;
    if (stage === 4) {
      stage = 0;
      save();
      game.levels.go('lagoon');
      return;
    }
    if (!playing) {
      playing = true;
      game.audio.play('switch');
      return;
    }
    if (!near) {
      game.audio.play('hit');
      return;
    }
    stage++;
    near = false;
    if (stage === 2) unlock();
    if (stage === 4) playing = false;
    save();
    game.audio.play(stage === 4 ? 'win' : 'pickup');
  }
  for (const id of ['ping', 'interact', 'jump']) level.onInput(id, ping);
  level.onTick(({ delta }) => {
    t += delta;
    const axis = (a: string, b: string) => Number(game.input.held(a)) - Number(game.input.held(b));
    const dx = axis('right', 'left'),
      dz = axis('down', 'up');
    if (playing && dx) dir = dx;
    const speed = playing ? 4.4 / Math.max(1, Math.hypot(dx, dz)) : 0;
    const { x, z } = craft.position;
    pilot.move(
      Math.abs(x + dx * speed * delta) > 8 ? 0 : dx * speed,
      Math.abs(z + dz * speed * delta) > 4.7 ? 0 : dz * speed,
    );
    kit.animate(t, stage, dir);
    if (!ready) return;
    const finished = stage === 4;
    near = !finished && Math.hypot(x - route[stage][0], z - route[stage][1]) <= 1.18;
    const hint = finished
      ? '信号已连通，任务完成'
      : !playing
        ? '左侧拖动 · 方向键驾驶'
        : near
          ? '已就位，发送声呐'
          : ['向右靠近黄色信标', '向上启动闸门', '向右穿越航道', '向下返回泊位'][stage];
    const label = finished
      ? '再来一局'
      : !playing
        ? stage
          ? '继续航行'
          : '开始潜航'
        : near
          ? '激活  E'
          : '声呐  E';
    const line = saveError ? '存档不可用' : hint;
    const key = [line, label, stage].join();
    if (key !== last) {
      panel(line, label, stage);
      last = key;
    }
  });
});
game.levels.go('lagoon');
game.start();
