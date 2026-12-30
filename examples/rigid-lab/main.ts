import * as T from '@tide3d/three';
import { Game, levels, physics, ui, GamePanel } from '@tide3d/engine';
import { table, colors, ink, mint, gold } from './table';

const scene = new T.Scene();
scene.background = new T.Color(0x080f22);
const camera = new T.PerspectiveCamera(34, 1.6, 0.08, 80);
camera.position.set(0, 12.3, 8.4);
camera.lookAt(0, 0.08, 0.24);
const game = new Game({ systems: [levels, physics, ui], scene, camera, gravity: -18, panelInput: true, keys: { KeyC: 'mode' } });
const stages = ['SLIDE', 'FILTER', 'BANK'];
const notes = ['1 KG     2 KG     GRIP', 'ONLY GOLD PASSES', '45 DEG   DEFLECT'];
let mode = 0;

game.levels.add('arena', (level) => {
  const makeBlock = table(level, mode);
  const shots = (mode === 2 ? [-1.5] : [-1.5, 0, 1.5]).map((z, i) => {
    const { carrier, trail } = makeBlock(i, z);
    const body = level.body(carrier, {
      type: 'dynamic',
      size: [0.7, 0.7, 0.7],
      mass: mode === 0 && i === 1 ? 2 : 1,
      friction: mode === 0 && i === 2 ? 0.7 : 0,
      restitution: mode === 0 && i === 0 ? 0.85 : 0,
      collisionLayer: [1, 31, 2][i]!,
    });
    return { body, trail, z };
  });
  const title = new GamePanel(1170, 91),
    bar = new GamePanel(1050, 66);
  level.mount(title, { anchor: 'top', width: 0.914, margin: 0.05 });
  level.mount(bar, { anchor: 'bottom', width: 0.82, margin: 0.05 });
  title
    .rect(0, 1, 7, 85, mint)
    .text('IMPULSE', 31, 0, { scale: 6, italic: true })
    .text('RIGID    /    0' + (mode + 1), 31, 62, { scale: 3, color: mint })
    .text(stages[mode]!, 1168, 1, { scale: 5, align: 'right', color: gold });
  const note = notes[mode]!;
  if (mode === 0) {
    ['1 KG', '2 KG', 'GRIP'].forEach((word, i) =>
      title.text(word, 835 + i * 129, 60, { scale: 3, color: colors[i] }),
    );
  } else title.text(note, 1168, 57, { scale: 3, align: 'right' });
  bar
    .button('jump', 0, 0, 400, 66, {
      label: 'SPACE   FIRE',
      scale: 4,
      color: ink,
      background: mint,
    })
    .button('mode', 411, 0, 303, 66, { label: 'C   MODE', scale: 4, color: ink, background: gold })
    .button('restart', 725, 0, 325, 66, { label: 'R   RESET', scale: 4, background: 0x29395a });
  let start = -1;
  function reset() {
    start = -1;
    for (const { body, z } of shots) body.teleport(-4, 0.35, z);
  }
  level.onInput('restart', reset);
  level.onInput('mode', () => {
    mode = (mode + 1) % stages.length;
    game.levels.go('arena');
  });
  level.onInput('jump', () => {
    reset();
    start = game.tick;
    for (const { body } of shots) body.applyImpulse(6, 0, 0);
  });
  level.onTick(() => {
    for (const { body, trail } of shots) {
      const x = body.worldPosition[0];
      trail.scale.x = Math.max(0.01, 4 + x);
      trail.position.x = (x - 4) / 2;
    }
  });
  level.inspect('lab', () => ({
    mode,
    age: start < 0 ? -1 : game.tick - start + 1,
    shots: shots.map(({ body }) => ({ p: body.worldPosition, v: body.velocity })),
  }));
});
game.levels.go('arena');
game.start();
