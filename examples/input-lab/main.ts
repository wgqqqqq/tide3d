import * as T from '@tide3d/three';
import { Game, levels, ui, GamePanel } from '@tide3d/engine';
import { instrument } from './instrument';

const scene = new T.Scene();
const camera = new T.OrthographicCamera(-8, 8, 5, -5, 0.1, 60);
camera.position.z = 20;
const game = new Game({
  systems: [levels, ui],
  scene,
  camera,
  touch: true,
  look: true,
  panelInput: true,
  keys: { KeyW: 'up', KeyS: 'down', KeyA: 'left', KeyD: 'right', Space: 'pulse' },
});

const mint = 0x71ffe7,
  orange = 0xffab58,
  dim = 0x87b2c6,
  ink = 0x092338;
const margin = 0.04;
const display = instrument(scene);

game.levels.add('bench', (level) => {
  const title = new GamePanel(360, 122)
    .rect(0, 0, 64, 6, mint)
    .text('01 / GYROSCOPE', 0, 21, { scale: 3, color: mint })
    .text('INPUT LAB', 0, 64, { scale: 6 });
  const stats = new GamePanel(312, 132);
  const stick = new GamePanel(350, 144);
  const pad = new GamePanel(280, 130);
  level.mount(title, { anchor: 'top-left', width: 0.28, margin });
  level.mount(stats, { anchor: 'top-right', width: 0.26, margin });
  level.mount(stick, { anchor: 'bottom-left', width: 0.28, margin });
  level.mount(pad, { anchor: 'bottom-right', width: 0.22, margin });

  let presses = 0,
    releases = 0,
    cancels = 0,
    yaw = 0,
    pitch = 0;
  let status = 'READY',
    previous = '';
  level.onInput('pulse', () => {
    presses++;
    status = 'HELD';
  });
  level.onRelease('pulse', ({ cancelled }) => {
    releases++;
    if (cancelled) cancels++;
    status = cancelled ? 'CANCELLED' : 'RELEASED';
  });

  level.onTick(({ delta }) => {
    const [x, z] = game.input.axis();
    const [dx, dy] = game.input.look();
    yaw += dx;
    pitch = T.MathUtils.clamp(pitch + dy, -0.5, 0.5);
    const held = game.input.held('pulse');
    display(delta, x, z, yaw, pitch, held);
    const key = [status, x, z, presses, releases].join();
    if (key === previous) return;
    previous = key;
    const color = status === 'CANCELLED' ? 0xff836d : held ? orange : mint;
    stats
      .clear()
      .text(status, 310, 0, { align: 'right', scale: 4, color })
      .rect(0, 46, 310, 2, 0x32677d);
    for (const [i, n] of [presses, releases, cancels].entries()) {
      const x = 310 - (2 - i) * 112;
      stats
        .text(['DOWN', 'UP', 'CANCEL'][i], x, 63, { align: 'right', color: dim })
        .text(String(n).padStart(2, '0'), x, 93, { align: 'right', scale: 3 });
    }
    stick
      .clear()
      .rect(0, 12, 118, 118, 0x193952)
      .rect(1, 13, 116, 116, ink)
      .rect(59, 13, 1, 116, 0x3e718f)
      .rect(1, 71, 116, 1, 0x3e718f)
      .rect(50 + 43 * x, 62 + 43 * z, 18, 18, mint)
      .text('WASD / MOVE', 142, 39, { scale: 3 })
      .text('DRAG / ROTATE', 142, 83, { color: dim });
    pad
      .clear()
      .rect(0, 0, 280, 130, held ? mint : orange)
      .text('PULSE', 140, 26, { align: 'center', scale: 5, color: ink })
      .text(held ? 'ACTIVE' : 'HOLD / SPACE', 140, 87, { align: 'center', scale: 2, color: ink })
      .button('pulse', 0, 0, 280, 130, { hold: true });
  });

  level.inspect('lab', () => {
    const [x, z] = game.input.axis();
    return {
      presses,
      releases,
      cancels,
      status,
      held: game.input.held('pulse'),
      x,
      z,
      yaw,
      pitch,
      pad: game.ui.bounds(pad) ?? null,
    };
  });
});
game.levels.go('bench');
game.start();
