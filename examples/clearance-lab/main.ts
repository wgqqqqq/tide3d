import * as T from '@tide3d/three';
import { Game, levels, physics, ui, GamePanel } from '@tide3d/engine';
import { addThirdPerson } from '@tide3d/engine/kits';
import { dock } from './dock';

const scene = new T.Scene();
const camera = new T.PerspectiveCamera(37, 1.6, 0.08, 90);
const game = new Game({
  systems: [levels, physics, ui],
  scene,
  camera,
  panelInput: true,
  touch: true,
  gravity: 0,
  keys: { KeyC: 'camera' },
});
const visual = dock(scene);
const origin = new T.Vector3(-5, 1, 0),
  forward = new T.Vector3(1, 0, 0);
const distance = 10;
const header = new GamePanel(1160, 100),
  buttons = new GamePanel(1080, 66);
const ink = 0x081f36,
  blue = 0x63ffe1,
  amber = 0xffbf50;
game.ui.mount(header, { anchor: 'top', width: 0.906, margin: 0.058 });
game.ui.mount(buttons, { anchor: 'bottom', width: 0.844, margin: 0.07 });
buttons
  .button('jump', 0, 0, 397, 66, { label: 'SPACE   GATE', background: blue, color: ink, scale: 4 })
  .button('interact', 410, 0, 305, 66, {
    label: 'E   SIZE',
    background: amber,
    color: ink,
    scale: 4,
  })
  .button('camera', 728, 0, 352, 66, {
    label: 'C   CAMERA',
    background: ink,
    color: blue,
    scale: 4,
  });

game.levels.add('dock', (level) => {
  const leaves = visual.gates.map((gate) => level.kinematic(gate, { size: [0.8, 2, 2.4] }));
  const anchor = new T.Group();
  anchor.position.set(5, 1, 0);
  level.add(anchor);
  anchor.add(visual.surveyor);
  const body = level.character(anchor);
  const rig = addThirdPerson(level, body, {
    yaw: -Math.PI / 2,
    height: 0.44,
    aimHeight: 0,
    distance,
    cameraRadius: 0.7,
  });
  const query = { maxDistance: distance, exclude: body };
  const gaps = [0, 1, 2.7];
  let mode = 1,
    width = 1,
    radius = 0.84,
    cameraMode = false,
    age = 0;
  let state = {
    ready: false,
    ray: 0,
    travel: 0,
    contactX: 0,
    contactZ: 0,
    occluded: false,
    arm: 0,
  };
  level.onInput('jump', () => {
    mode = (mode + 1) % gaps.length;
    age = 0;
  });
  level.onInput('interact', () => {
    radius = radius > 0.5 ? 0.36 : 0.84;
    age = 0;
  });
  level.onInput('camera', () => {
    cameraMode = !cameraMode;
    age = 0;
  });
  level.inspect('lab', () => ({ ...state, mode, radius, width, cameraMode }));
  let previous = '';
  level.onTick(() => {
    const target = gaps[mode];
    width += T.MathUtils.clamp(target - width, -0.08, 0.08);
    leaves.forEach((gate, i) => gate.moveTo(0, 1, (i ? 1 : -1) * (1.2 + width / 2)));
    rig.update({ axis: [0, 0] });
  });
  level.afterStep(() => {
    // Probe the new gate and read the camera after its follow callback.
    age = Math.abs(width - gaps[mode]) < 0.001 ? age + 1 : 0;
    const ray = game.physics.raycast(origin, forward, query);
    const hit = game.physics.sweepSphere(origin, radius, forward, query);
    const arm = 5 - camera.position.x;
    if (!cameraMode) {
      camera.position.set(-5.4, 12.8, 16.4);
      camera.lookAt(0, 0.05, 0);
    }
    state = {
      ready: age > 4,
      ray: ray?.distance ?? distance,
      travel: hit?.distance ?? distance,
      contactX: hit?.point.x ?? 0,
      contactZ: hit?.point.z ?? 0,
      occluded: rig.occluded,
      arm,
    };
    visual.show(state.travel, radius, state.ray, hit?.point, cameraMode);
    const label = (v: number) => (v === distance ? 'CLEAR' : v.toFixed(2) + ' M');
    const lines = [
      width.toFixed(2),
      radius.toFixed(2),
      label(state.ray),
      label(state.travel),
      cameraMode,
      rig.occluded,
    ].join();
    if (previous === lines) return;
    previous = lines;
    header
      .clear()
      .rect(0, 0, 8, 94, amber)
      .text('CLEARANCE', 30, 3, { scale: 6, italic: true })
      .text('GATE ' + width.toFixed(2) + ' M    POD ' + (2 * radius).toFixed(2) + ' M', 31, 66, {
        scale: 3,
        color: blue,
      })
      .rect(703, 0, 457, 96, ink)
      .text('RAY', 727, 14, { scale: 3, color: blue })
      .text(label(state.ray), 1136, 14, { scale: 3, align: 'right', color: blue })
      .text(cameraMode ? 'CAMERA' : 'POD', 727, 56, { scale: 3, color: amber })
      .text(cameraMode ? (rig.occluded ? 'SHORTENED' : 'CLEAR') : label(state.travel), 1136, 56, {
        scale: 3,
        align: 'right',
        color: amber,
      });
  });
});
game.levels.go('dock');
game.start();
