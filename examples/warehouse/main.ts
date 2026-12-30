import * as T from '@tide3d/three';
import { Game, ui } from '@tide3d/engine';
import { route, Shift } from './dispatch';
import { depot } from './depot';
import { fleet } from './fleet';
import { panel } from './hud';

const scene = new T.Scene();
const camera = new T.PerspectiveCamera(39, 1.6, 0.16, 95);
const renderer = new T.WebGLRenderer({ antialias: true });
renderer.setSize(1280, 800);
renderer.shadowMap.enabled = true;
document.body.appendChild(renderer.domElement);
const game = new Game({
  systems: [ui],
  scene,
  camera,
  renderer,
  panelInput: true,
  keys: { Enter: 'dispatch', Space: 'gate', KeyC: 'camera', KeyB: 'bulk', KeyR: 'reset' },
});
const signal = depot(scene),
  robots = fleet(scene),
  hud = panel(game);
let shift = new Shift(false),
  close = false;
const restart = (bulk: boolean) => {
  shift.flow.dispose();
  shift = new Shift(bulk);
};
function present() {
  const lead = shift.flow.agents[0];
  if (close) {
    const frame = route.frame(lead.s);
    camera.position.copy(frame.point(lead.x + 4.6, 4.9, 5.2));
    camera.lookAt(frame.point(lead.x, 0.86, -0.6));
  } else {
    camera.position.set(8.1, 18.5, 25.4);
    camera.lookAt(0, 0.25, 1.34);
  }
  signal(shift);
  robots(shift);
  hud(shift, close);
  scene.userData.trial = { ...shift.trial(), close };
}

game.onTick(() => {
  const input = game.input;
  if (input.pressed('reset')) restart(shift.bulk);
  if (input.pressed('bulk')) restart(!shift.bulk);
  if (input.pressed('camera')) close = !close;
  if (input.pressed('dispatch')) {
    if (shift.state === 'complete') restart(shift.bulk);
    shift.state = 'moving';
  }
  if (input.pressed('gate') && shift.state !== 'complete') {
    if (shift.closed) shift.cleared++;
    shift.closed = !shift.closed;
  }
  shift.step();
  present();
});
present();
game.start();
