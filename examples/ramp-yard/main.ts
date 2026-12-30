/// <reference path="./assets.d.ts" />
import * as T from '@tide3d/three';
import { Game, levels, physics, audio, ui, GamePanel } from '@tide3d/engine';
import { forgeMaps } from '../forge-lab/textures';
import latch from './clack.wav';

const scene = new T.Scene();
const camera = new T.OrthographicCamera(-8.8, 8.8, 5.5, -5.5, 0.1, 90);
camera.position.set(5, 10, 23);
camera.lookAt(0, 1, 0);
const game = new Game({ systems: [levels, physics, audio, ui], scene, camera, touch: true, panelInput: true });
game.audio.load('latch', latch, { volume: 0.62 });
scene.background = new T.Color(0x11203a);
const sun = new T.DirectionalLight(0xffede0, 3);
sun.position.set(-4, 9, 6);
const edge = new T.PointLight(0x59efff, 58);
edge.position.set(1, 4, -2);
scene.add(sun, edge, new T.HemisphereLight(0xc6eeff, 0x947366, 1.6));

const solid = (color: number) =>
  new T.MeshStandardMaterial({ color, roughness: 0.52, metalness: 0.28 });
const graphite = solid(0x163350),
  steel = solid(0x4f718d),
  yellow = solid(0xffae18),
  ivory = solid(0xf7f0d2);
const light = new T.MeshBasicMaterial({ color: 0x65ffdf });
const maps = forgeMaps();
for (const map of [maps.normalMap, maps.roughnessMap]) map.repeat.set(2, 1);
const plate = new T.MeshStandardMaterial({
  color: 0xdb7043,
  roughness: 0.94,
  metalness: 0.85,
  ...maps,
});
const cube = new T.BoxGeometry();
function box(
  mat: T.Material,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  parent: T.Object3D = scene,
) {
  const mesh = new T.Mesh(cube, mat);
  mesh.position.set(x, y, z);
  mesh.scale.set(w, h, d);
  parent.add(mesh);
  return mesh;
}

// The visual deck and collider share dimensions. The incline uses a separate pivot.
const base = box(graphite, 0, -0.4, 0, 14, 0.8, 3.4);
const upper = box(steel, 5, 1, 0, 4, 2, 3.4);
const pivot = new T.Group();
pivot.position.set(0, 1, 0);
scene.add(pivot);
game.physics.attach(base, { type: 'static', size: [14, 0.8, 3.4] });
game.physics.attach(upper, { type: 'static', size: [4, 2, 3.4] });
const ramp = game.physics.attach(pivot, {
  type: 'static',
  collider: 'ramp',
  size: [6, 2, 3.4],
  uphill: '+x',
});
const slope = Math.atan2(2, 6);
box(graphite, 0, 0.78, 0, 6.2, 0.21, 3.16).rotation.z = slope;
box(plate, 0, 0.92, 0, Math.hypot(6, 2), 0.16, 3.4).rotation.z = slope;
for (const z of [-1.66, 1.66]) {
  box(yellow, 0, 0.94, z, 6.35, 0.19, 0.13).rotation.z = slope;
  for (const x of [-5, 5]) box(light, x, x < 0 ? -0.12 : 1.88, z, 3.6, 0.04, 0.12);
}
for (let i = 0; i < 10; i++) {
  const h = Math.max(0.03, i * 0.2 - 0.15);
  box(i % 2 ? steel : graphite, -2.65 + i * 0.6, h / 2, 0, 0.39, h, 2.9);
}
for (const x of [-6, -4, 4, 6]) {
  box(steel, x, -1.28, 0, 1.24, 1.15, 2.5);
  box(graphite, x, -1.77, 0, 1.48, 0.25, 2.72);
}
for (let i = 0; i < 12; i++)
  box(graphite, 3.37 + i * 0.298, 0.88, 1.71, 0.13, 0.84, 0.04).rotation.z = -0.23;
for (let i = 0; i < 32; i++) {
  const h = 1.6 + 1.65 * Math.cos(i * 1.8);
  box(graphite, i * 0.71 - 12, h / 2 - 4, -6, 0.64, h + 2, 1);
  box(steel, i * 0.71 - 12, h - 3, -6, 0.66, 0.065, 1.05);
}
for (const x of [-5.7, 5.7]) {
  const y = x > 0 ? 2 : 0;
  box(steel, x, y + 0.78, -1.43, 0.13, 1.56, 0.13);
  box(yellow, x, y + 1.54, -1.43, 0.58, 0.17, 0.36);
  box(light, x, y + 1.83, -1.43, 0.32, 0.48, 0.24);
  box(light, x, y + 0.012, 0, 1.1, 0.02, 1.65);
}

// World-space motion belongs to Rust. Only the visible chassis tilts.
const bot = new T.Group(),
  cab = new T.Group();
bot.position.set(-5.7, 0.5, 0);
bot.add(cab);
scene.add(bot);
const body = game.physics.attach(bot, { type: 'dynamic', size: [0.76, 1, 0.85] });
box(yellow, 0, 0.11, 0, 1.07, 0.76, 0.86, cab);
box(graphite, 0, 0.15, 0.431, 0.85, 0.4, 0.05, cab);
box(ivory, 0, 0.53, 0, 0.72, 0.09, 0.61, cab);
for (const side of [-1, 1]) {
  box(light, side * 0.21, 0.15, 0.47, 0.095, 0.16, 0.04, cab);
  box(graphite, 0, -0.32, side * 0.32, 1.17, 0.35, 0.27, cab);
  for (const x of [-0.4, 0, 0.4]) box(steel, x, -0.32, side * 0.463, 0.19, 0.19, 0.07, cab);
}
const panel = new GamePanel(1160, 90);
game.ui.mount(panel, { x: 0.055, y: 0.06, width: 0.89, height: 0.1125 });
const controls = new GamePanel(940, 64);
controls
  .rect(0, 0, 940, 64, 0x071629)
  .text('LEFT / RIGHT    DRIVE', 22, 21, { scale: 3 })
  .button('interact', 617, 0, 323, 64, {
    label: 'SPACE   JUMP',
    scale: 3,
    color: 0x0c1b2a,
    background: 0x65ffdf,
  });
game.ui.mount(controls, { x: 0.13, y: 0.856, width: 0.74, height: 0.08 });
let zone = '',
  trips = 0,
  east = true,
  pulses = 0,
  jumpRequested = false;
// A query observes the most recent completed Rust step, including during inspection.
function surface() {
  const [x, y, z] = body.worldPosition;
  const hit = game.physics.raycast([x + 0.38, y, z], [0, -1, 0], { exclude: body, maxDistance: 5 });
  const grounded = !!hit && hit.distance < 0.501;
  return {
    x,
    y,
    grounded,
    nx: hit?.normal.x ?? 0,
    height: hit?.point.y ?? 0,
    zone: !grounded ? 'AIR' : hit?.body === ramp ? 'RAMP' : 'DECK',
  };
}
function jump() {
  jumpRequested = true;
}
game.input.on('jump', jump);
game.input.on('interact', jump);
game.onTick(() => {
  const { x, nx, grounded, zone: next } = surface();
  if (jumpRequested && grounded) body.applyImpulse(0, 6.8, 0);
  jumpRequested = false;
  const dir = Number(game.input.held('right')) - Number(game.input.held('left'));
  body.move((x < -6.2 && dir < 0) || (x > 6.2 && dir > 0) ? 0 : dir * 3.8, 0);
  cab.rotation.z = grounded ? Math.asin(-nx) : 0;
  cab.position.y = grounded ? -0.38 * Math.abs(nx) : 0;
  if (grounded && (east ? x >= 5.35 : x <= -5.35)) {
    east = !east;
    trips++;
    if (game.audio.playAt('latch', bot, { distance: 25 })) pulses++;
    zone = '';
  }
  if (next !== zone) {
    zone = next;
    panel
      .clear()
      .rect(0, 0, 10, 81, 0xffaf36)
      .text('RAMP YARD', 30, 0, { scale: 6 })
      .text(east ? 'REACH THE UPPER BEACON' : 'RETURN TO LOWER BEACON', 31, 63, {
        scale: 2,
        color: 0x65ffdf,
      })
      .text('RUNS   ' + trips, 1140, 3, { align: 'right', scale: 4 })
      .text(
        zone === 'RAMP' ? 'RAMP   ' + ((Math.asin(-nx) * 180) / Math.PI).toFixed(1) + ' DEG' : zone,
        1140,
        56,
        { align: 'right', scale: 3, color: 0x65ffdf },
      );
  }
});
game.levels.add('yard', (level) => level.inspect('cart', () => ({ ...surface(), trips, pulses })));
game.levels.go('yard');
game.start();
