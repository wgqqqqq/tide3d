import * as T from '@tide3d/three';
import { Game } from '@tide3d/engine';
import { frame, grid, gap, pose, curvature, length } from './course';
import { coupe } from './cars';
import { horizon } from './sky';
import { buildTrack } from './world';
import { Race } from './race';
import { dashboard } from './hud';
import { clamp, mix, sin, cos, seed, Ink } from './kit';

const scene = new T.Scene(),
  camera = new T.PerspectiveCamera(55, 1.6, 0.1, 800);
const renderer = new T.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(1);
renderer.setSize(1440, 900);
document.body.appendChild(renderer.domElement);
const game = new Game({
  scene,
  camera,
  renderer,
  saveKey: 'solara.gp.1',
  panelInput: true,
  keys: {
    KeyW: 'up',
    ArrowUp: 'up',
    KeyA: 'left',
    ArrowLeft: 'left',
    KeyS: 'down',
    ArrowDown: 'down',
    KeyD: 'right',
    ArrowRight: 'right',
    Space: 'nitro',
    KeyP: 'pause',
    KeyR: 'restart',
    KeyM: 'mute',
    Enter: 'start',
  },
});
const sky = horizon(scene);
const sectors = buildTrack(scene);
const cars = Array.from({ length: 6 }, (_, i) => {
  const model = coupe(i);
  scene.add(model.car);
  pose(model.car, grid + i * 4.92, i === 0 ? 0 : i % 2 ? -3.48 : 3.48, 0);
  return model;
});
const touch =
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(pointer:coarse)').matches;
const hud = dashboard(game, touch);
const audio = game.audio;
for (const [name, hz, to, dur, gain] of [
  ['light', 555, 550, 0.11, 0.075],
  ['launch', 1024, 1300, 0.28, 0.067],
  ['jet', 202, 830, 0.28, 0.055],
  ['charge', 706, 1544, 0.16, 0.064],
  ['hit', 147, 29, 0.175, 0.116],
  ['finish', 480, 1210, 0.43, 0.08],
] as const)
  audio.define(name, { frequency: hz, endFrequency: to, duration: dur, volume: gain });
const sound = (name: string) => {
  audio.play(name);
};
let best = 0;
try {
  const prev = game.load<{ best: number }>();
  if (prev && prev.best > 0) best = prev.best;
} catch {}
let race = new Race(best, sound),
  cruise = false;
const pressed = (a: string) => game.input.held(a);
const restart = () => {
  race = new Race(race.best, sound);
  cruise = false;
  race.begin();
};
const start = () => {
  if (race.paused) {
    race.paused = false;
    return;
  }
  if (race.mode === 'finish') restart();
  if (race.mode === 'grid') race.begin();
  cruise = true;
};
game.input.on('start', start);
game.input.on('up', () => {
  cruise = false;
  race.begin();
});
// Cruise resumes after braking. Pressing W takes manual control.
if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
  window.addEventListener('blur', () => {
    if (race.mode === 'lights' || race.mode === 'race') race.paused = true;
  });
}
game.input.on('restart', () => {
  restart();
  cruise = !pressed('up');
});
game.input.on('pause', () => {
  if (race.mode === 'lights' || race.mode === 'race') race.paused = !race.paused;
});
game.input.on('mute', () => {
  audio.muted = !audio.muted;
});
const dashRays = new Ink(),
  random = seed(3024);
for (let i = 0; i < 30; i++) {
  const x = (i % 2 ? -1 : 1) * (4.2 + random() * 2.2),
    y = -1 + random() * 6,
    z = 4 - random() * 14;
  dashRays.tri([x, y, z], [x + 0.018, y + 0.038, z], [x, y, z - 1.3 - random() * 4], 0xffefd4);
}
const trails = dashRays.mesh(
  new T.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.48,
    side: T.DoubleSide,
    depthWrite: false,
  }),
);
scene.add(trails);
const view = () => {
  const p = race.you;
  for (let i = 0; i < 6; i++) {
    const a = race.cars[i],
      m = cars[i];
    const corner = curvature(a.s);
    const lean = clamp(corner * a.v * a.v * 0.00077 + a.vx * 0.006, -0.092, 0.092);
    pose(m.car, a.s, a.x, 0.022, -a.vx * 0.014);
    m.body.rotation.z = lean;
    m.body.rotation.x = a.braking && a.v > 0 ? -0.034 : 0;
    m.fire.visible = !i && race.boost;
    m.stop.visible = a.braking;
  }
  const f = frame(p.s);
  const d = p.v / 74,
    kick = race.bump * 0.008;
  const pos = f.point(
    p.x * 0.83 + kick * sin(race.time * 2.31),
    2.77 + d * 0.49 + kick * cos(race.time),
    7.32 + d * 0.4,
  );
  camera.position.set(...pos);
  const target = frame(p.s + 8).point(p.x * 0.83 + p.vx * 0.092, 0.54);
  const straight = f.point(p.x * 0.9, 0.54, -8);
  camera.lookAt(
    ...(straight.map((v, i) => mix(v, target[i], 0.12 + 0.77 * d)) as [number, number, number]),
  );
  const fov = 55 + 6 * d + (race.boost ? 6 : 0);
  if (Math.abs(camera.fov - fov) > 0.018) {
    camera.fov = race.mode === 'lights' ? 55 : mix(camera.fov, fov, 0.133);
    camera.updateProjectionMatrix();
  }
  sky.position.copy(camera.position);
  trails.visible = race.boost;
  pose(trails, p.s, p.x, 0);
  for (const { node, s } of sectors) {
    const delta = gap(s, p.s);
    node.visible = delta > -75 && delta < 242;
  }
};
let revving = false;
game.onTick(({ tick }) => {
  const before = race.mode;
  const gas = pressed('up') || cruise;
  race.tick({
    steer: Number(pressed('right')) - Number(pressed('left')),
    gas,
    brake: pressed('down'),
    boost: pressed('nitro'),
  });
  if (race.mode === 'finish' && before !== race.mode && race.newBest) {
    try {
      game.save({ best: race.best });
    } catch {}
  }
  const drive = race.mode === 'race' && !race.paused;
  if (drive && tick % 3 === 0) {
    const v = race.you.v,
      f = 45 + v * 0.9 + (v % 13) * 3.85;
    audio.sustain([
      { wave: 'sawtooth', frequency: f, cutoff: 270 + v * 3.8, volume: gas ? 0.056 : 0.032 },
      { wave: 'sine', frequency: f * 0.5, volume: 0.031 },
      {
        wave: 'noise',
        frequency: race.boost ? 1730 : 720,
        volume: v * (race.boost ? 0.00097 : 0.00037),
      },
    ]);
    revving = true;
  } else if (!drive && revving) {
    audio.sustain([]);
    revving = false;
  }
  if ((before !== 'finish' && before !== 'grid' && !race.paused) || tick === 1) view();
  hud(race, audio.muted);
});
function stats() {
  const p = race.you;
  return {
    state: race.paused ? 'paused' : race.mode,
    lap: race.lap,
    place: race.rank,
    ticks: race.time,
    kmh: Math.round(p.v * 3.6),
    cruise,
    touch,
    meters: Math.round(p.s),
    distance: Math.round(length),
    lane: +p.x.toFixed(2),
    boost: race.boost,
    energy: Math.floor(race.juice),
    hits: race.hits,
    pads: race.rings,
    best: race.best,
    muted: audio.muted,
  };
}
Object.assign(globalThis, { solara: stats });
view();
hud(race, audio.muted);
game.start();
