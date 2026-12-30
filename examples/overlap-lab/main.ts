import * as T from '@tide3d/three';
import { Game, levels, physics, ui, GamePanel } from '@tide3d/engine';
import { observatory } from './observatory';

const scene = new T.Scene();
const camera = new T.PerspectiveCamera(37, 1.6, 0.08, 90);
camera.position.set(0, 12.8, 13.6);
camera.lookAt(0, 0.4, 0.5);
const game = new Game({ systems: [levels, physics, ui], scene, camera, panelInput: true, gravity: 0, keys: { KeyC: 'channel' } });

const amber = 0xffb451,
  ice = 0x53dfff,
  rose = 0xff8ebd,
  ink = 0x0a152e;
const modes = [
  { label: 'ALL', mask: -1, color: 0xddefff },
  { label: 'SOLAR', mask: 1 << 1, color: amber },
  { label: 'LUNAR', mask: 1 << 31, color: ice },
];

game.levels.add('array', (level) => {
  const visuals = observatory(level.root);
  const panels = [
    // The angled far panel's AABB reaches the small field. Its actual box does not.
    { x: -3.75, z: -1.9, yaw: -0.55, layer: 1 },
    { x: 3.85, z: 2.1, yaw: -0.55, layer: 1 },
    { x: 0.1, z: -4.45, yaw: -Math.PI / 4, layer: 1 },
    { x: -1.8, z: 2.3, yaw: Math.PI / 4, layer: 31 },
    { x: 2.1, z: -2.5, yaw: Math.PI / 4, layer: 31 },
    { x: 4.7, z: -0.6, yaw: Math.PI / 4, layer: 31 },
    { x: 0, z: 2.85, yaw: Math.PI / 4, layer: 0 },
  ].map(({ x, z, yaw, layer }) => {
    const size: [number, number, number] = layer === 1 ? [3.3, 1.6, 0.65] : [0.95, 1.6, 0.95];
    const target = visuals.receiver(size, layer === 1 ? amber : layer ? ice : rose);
    target.node.position.set(x, 0.8, z);
    target.node.rotation.y = yaw;
    const body = level.body(target.node, {
      type: layer ? 'static' : 'sensor',
      size,
      queryLayer: layer,
      queryYaw: yaw,
    });
    return { body, show: target.show };
  });

  const title = new GamePanel(1160, 100);
  const keys = new GamePanel(1050, 62);
  level.mount(title, { anchor: 'top', width: 0.906, margin: 0.054 });
  level.mount(keys, { anchor: 'bottom', width: 0.82, margin: 0.055 });
  keys
    .button('jump', 0, 0, 398, 62, {
      label: 'SPACE   RANGE',
      color: ink,
      background: 0xddefff,
      scale: 4,
    })
    .button('channel', 410, 0, 314, 62, {
      label: 'C   LAYER',
      color: ink,
      background: ice,
      scale: 4,
    })
    .button('interact', 736, 0, 314, 62, {
      label: 'E   SENSOR',
      color: ink,
      background: rose,
      scale: 4,
    });

  let mode = 0,
    radius = 3.15,
    includeSensors = false;
  let hits = '',
    previous = '';
  level.onInput('channel', () => (mode = (mode + 1) % modes.length));
  level.onInput('jump', () => (radius = radius < 4 ? 5.25 : 3.15));
  level.onInput('interact', () => (includeSensors = !includeSensors));
  level.inspect('lab', () => ({ mode, radius, includeSensors, hits }));
  level.onTick(({ tick }) => {
    const { label, mask, color } = modes[mode];
    const found = game.physics.overlapSphere(visuals.center, radius, { mask, includeSensors });
    visuals.scan(radius, color, tick);
    hits = found.map((body) => panels.findIndex((p) => p.body === body)).join('');
    const key = [hits, mode, radius, includeSensors].join();
    if (previous === key) return;
    previous = key;
    for (const panel of panels) panel.show(found.includes(panel.body));
    title
      .clear()
      .rect(0, 2, 8, 91, color)
      .text('ECHO ARRAY', 28, 2, { scale: 6, italic: true })
      .text('R ' + radius.toFixed(2) + ' M    ' + label, 29, 67, { scale: 3, color })
      .rect(801, 0, 359, 94, ink)
      .text('LOCKS', 824, 12, { scale: 4, color })
      .text(found.length + ' / 7', 1138, 12, { align: 'right', scale: 4, color })
      .text('SENSOR ' + (includeSensors ? 'ON' : 'OFF'), 824, 59, { scale: 3, color: rose });
  });
});
game.levels.go('array');
game.start();
