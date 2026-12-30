/// <reference path="../skybreak/assets.d.ts" />
import * as T from '@tide3d/three';
import { Game, levels, models, type Level, type GameModel } from '@tide3d/engine';
import { addLogistics } from '@tide3d/engine/kits';
import suit from '../skybreak/aviator.glb';
import { harborView } from './harbor';

const scene = new T.Scene(),
  camera = new T.PerspectiveCamera(52, 1.6, 0.12, 500);
const renderer = new T.WebGLRenderer();
renderer.toneMapping = T.ACESFilmicToneMapping;
function resize() {
  const w = Math.floor(Math.min(innerWidth, innerHeight * camera.aspect));
  renderer.setSize(w, Math.floor(w / camera.aspect));
}
resize();
addEventListener('resize', resize);
document.body.appendChild(renderer.domElement);
const game = new Game({
  systems: [levels, models],
  scene,
  camera,
  renderer,
  saveKey: 'nightport.dispatch.v2',
  keys: {
    KeyA: 'yard',
    KeyD: 'mill',
    Space: 'auto',
    KeyF: 'visit',
    KeyP: 'save',
    KeyR: 'restart',
    KeyN: 'crew',
    KeyM: 'map',
    KeyL: 'light',
  },
});

function shift(level: Level, captain: GameModel) {
  const line = addLogistics(level, 'channel', {
    population: 100,
    seed: 7104,
    credits: 60,
    travel: 210,
    capacity: 12,
    burst: 2,
    freight: 2,
    sites: [
      { id: 'yard', stock: 0, batch: 6, input: 2, period: 60, output: 1, price: 16 },
      { id: 'mill', rank: 1, stock: 0, batch: 6, input: 2, period: 60, output: 2, price: 5 },
    ],
  });
  const view = harborView(game, level, scene, camera, captain);
  const fresh = () => ({
    away: false,
    map: false,
    crew: false,
    lights: true,
    previous: '',
    received: 0,
    offsite: 0,
    shift: 1,
    won: 0,
    hulls: 0,
    cells: 0,
    last: '',
  });
  let log = fresh(),
    checkpoint = 0,
    save = false;
  level.persist('logbook', {
    save: () => ({ ...log }),
    restore: (v: typeof log) => {
      if (v.received !== line.stats.sites.reduce((n, f) => n + f.delivered, 0))
        throw Error('Delivery log mismatch');
      log = { ...v };
      checkpoint = line.stats.tick;
    },
  });
  if (line.stats.tick === 0) line.closeFor(240);
  for (const id of ['yard', 'mill', 'auto']) {
    level.onInput(id, () => {
      line.prioritize(id === 'auto' ? null : id);
      view.signal();
    });
  }
  level.onInput('visit', () => {
    log.away = !log.away;
  });
  level.onInput('crew', () => {
    log.crew = !log.crew;
  });
  level.onInput('map', () => {
    log.map = !log.map;
  });
  level.onInput('light', () => {
    log.lights = !log.lights;
  });
  level.onInput('save', () => {
    save = true;
  });
  level.onInput('restart', () => {
    line.reset();
    line.closeFor(240);
    log = fresh();
    save = true;
  });
  let prior = line.stats.shipment;
  level.onTick(() => {
    const s = line.stats,
      [yard, mill] = s.sites;
    const received = yard.delivered + mill.delivered;
    if (received !== log.received) {
      if (!prior || prior.quantity !== received - log.received) throw Error('Shipment mismatch');
      if (log.away) log.offsite += prior.quantity;
      log.previous = prior.id;
      log.received = received;
    }
    prior = s.shipment;
    // Every four trips the buyers swap quotas. Goods sold before this shift
    // cannot count again, even when a process restarts with a ship in flight.
    const deadline = 240 + log.shift * 840 + 180;
    const hulls = yard.produced - log.hulls,
      cells = mill.produced - log.cells;
    const targets = log.shift % 2 ? [9, 6] : [3, 18];
    const goal = { hulls, cells, targets, left: deadline - s.tick };
    if (s.tick === deadline) {
      const met = hulls >= targets[0] && cells >= targets[1];
      if (met) log.won++;
      log.last = met ? 'MET' : 'MISSED';
      log.shift++;
      log.hulls = yard.produced;
      log.cells = mill.produced;
      save = true;
    }
    if (save || s.tick % 900 === 0) {
      game.save();
      checkpoint = s.tick;
      save = false;
    }
    const shown = view.draw(s, log, goal, checkpoint);
    scene.userData.dispatch = { ...s, ...log, goal, checkpoint, ...shown };
  });
}
game.load();
game.start();
game.models
  .load(suit)
  .then((captain) => {
    game.levels.add('dispatch', (level) => shift(level, captain));
    game.levels.go('dispatch');
  })
  .catch((e) => {
    scene.userData.failure = String(e);
    console.error('Dispatch setup failed', e);
  });
