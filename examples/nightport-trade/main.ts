/// <reference path="../skybreak/assets.d.ts" />
import * as T from '@tide3d/three';
import { Game, levels, models, type Level, type GameModel } from '@tide3d/engine';
import { addTrade } from '@tide3d/engine/kits';
import suit from '../skybreak/aviator.glb';
import { archipelago } from './islands';

const scene = new T.Scene(),
  camera = new T.PerspectiveCamera(52, 1.6, 0.1, 500);
const renderer = new T.WebGLRenderer({ antialias: true });
renderer.toneMapping = T.ACESFilmicToneMapping;
function fit() {
  const w = Math.floor(Math.min(innerWidth, innerHeight * camera.aspect));
  renderer.setSize(w, Math.floor(w / camera.aspect));
}
fit();
addEventListener('resize', fit);
document.body.appendChild(renderer.domElement);
const game = new Game({
  systems: [levels, models],
  scene,
  camera,
  renderer,
  saveKey: 'nightport.trade.v2',
  keys: {
    KeyA: 'yard',
    KeyD: 'mill',
    Space: 'auto',
    KeyM: 'map',
    KeyF: 'follow',
    KeyN: 'markets',
    KeyP: 'save',
    KeyR: 'restart',
  },
});

function open(level: Level, captain: GameModel) {
  const fleet = addTrade(level, 'ferries', {
    credits: 240,
    carriers: ['port', 'port', 'port'],
    price: 6,
    capacity: 4,
    travel: 180,
    freight: 2,
    sites: [
      { id: 'port', stock: 24, target: 8, produce: 4, consume: 0, period: 60 },
      { id: 'yard', stock: 0, target: 8, produce: 0, consume: 2, period: 60 },
      { id: 'mill', stock: 0, target: 8, produce: 0, consume: 2, period: 60 },
    ],
  });
  const view = archipelago(game, level, scene, camera, captain);
  const fresh = () => ({ mode: 0, markets: false, shift: 1, won: 0, yard: 0, mill: 0, last: '' });
  let log = fresh(),
    save = false,
    saved = 0;
  level.persist('contracts', {
    save: () => ({ ...log }),
    restore: (v: typeof log) => {
      if (v.yard + v.mill > fleet.stats.delivered) throw Error('Contracts exceed receipts');
      log = { ...v };
      saved = fleet.stats.tick;
    },
  });
  if (!fleet.stats.tick) fleet.closeFor(120);
  for (const name of ['yard', 'mill', 'auto']) {
    level.onInput(name, () => {
      fleet.prioritize(name === 'auto' ? null : name);
      view.signal();
    });
  }
  level.onInput('follow', () => {
    log.mode = log.mode === 1 ? 0 : 1;
  });
  level.onInput('map', () => {
    log.mode = log.mode === 2 ? 0 : 2;
  });
  level.onInput('markets', () => {
    log.markets = !log.markets;
  });
  level.onInput('save', () => {
    save = true;
  });
  level.onInput('restart', () => {
    fleet.reset();
    fleet.closeFor(120);
    log = fresh();
    save = true;
  });
  level.onTick(() => {
    const state = fleet.stats,
      [, yard, mill] = state.sites;
    // One contract per round trip. Loading commits the destination and price.
    const goal = {
      shift: log.shift,
      left: 60 + log.shift * 360 - state.tick,
      yard: yard.delivered - log.yard,
      mill: mill.delivered - log.mill,
      needY: log.shift % 2 ? 8 : 4,
      needM: log.shift % 2 ? 4 : 8,
    };
    if (goal.left === 0) {
      log.last = goal.yard >= goal.needY && goal.mill >= goal.needM ? 'MET' : 'MISSED';
      if (log.last === 'MET') log.won++;
      log.yard = yard.delivered;
      log.mill = mill.delivered;
      log.shift++;
      save = true;
    }
    if (save) {
      game.save();
      saved = state.tick;
      save = false;
    }
    const presentation = view.draw(state, log, goal, saved);
    scene.userData.trade = { ...state, ...log, goal, saved, ...presentation };
  });
}
game.load();
game.start();
game.models
  .load(suit)
  .then((captain) => {
    game.levels.add('trade', (level) => open(level, captain));
    game.levels.go('trade');
  })
  .catch((e) => {
    scene.userData.failure = String(e);
    console.error('Trade setup failed', e);
  });
