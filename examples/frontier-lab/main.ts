/// <reference path="../skybreak/assets.d.ts" />
import * as T from '@tide3d/three';
import { Game, levels, physics, models, ui, GamePanel, AssetStream, NavGrid, type SaveSnapshot } from '@tide3d/engine';
import { addBuildSite } from '@tide3d/engine/kits';
import kit from '../skybreak/kit.glb';
import { lodge, shore } from './island';

const scene = new T.Scene();
const camera = new T.PerspectiveCamera(36, 1.6, 0.1, 90);
const sun = shore(scene);
const cabin = lodge();
const game = new Game({
  systems: [levels, physics, models, ui],
  saveKey: 'frontier-lab.v2',
  scene,
  camera,
  panelInput: true,
  keys: { KeyN: 'travel', KeyX: 'remove', KeyL: 'load', KeyJ: 'damage', KeyH: 'repair' },
});
let saved: SaveSnapshot | undefined;
let round = 0;
game.levels.add('islands', (level) => {
  const visits = ++round;
  const lanes = level.own(new NavGrid(7, 5));
  const site = addBuildSite(level, 'base', {
    navigation: { grid: lanes, origin: [-3, -2] },
    pieces: {
      cabin: {
        model: cabin,
        size: [3.1, 2.9, 2],
        cost: { wood: 3 },
        tags: ['house'],
        state: { hp: 2 },
        onSync(clone, state) {
          clone.scale.y = Number(state.hp) / 2;
        },
      },
    },
    inventory: { wood: 5 },
    persist: true,
  });
  const bank = level.own(new AssetStream({ budgetBytes: 65536 }));
  const areas = bank.regions(level, { radius: 8, retain: 10, preload: 21, concurrency: 1 });
  const loads = [0, 0];
  for (const [i, x] of [0, 20].entries()) {
    const key = i ? 'ice' : 'pine';
    const ref = bank.define(
      key,
      () => {
        loads[i]++;
        return game.loadScene(
          {
            version: 1,
            nodes: [
              {
                id: key,
                asset: 'kit',
                node: i ? 'Seal' : 'Beacon',
                at: [x, 0, -3],
                tags: ['landmark'],
              },
            ],
          },
          { kit },
        );
      },
      { bytes: 65536 },
    );
    areas.add(ref, [x, 0]);
  }
  let turn = 0,
    away = false,
    notice = '',
    ready = false;
  const head = new GamePanel(1100, 92),
    bar = new GamePanel(1100, 66);
  level.mount(head, { anchor: 'top', width: 0.9, margin: 0.04 });
  level.mount(bar, { anchor: 'bottom', width: 0.9, margin: 0.05 });
  const ink = 0x152f39,
    cream = 0xffefc1;
  function paint(label: string) {
    notice = label;
    head
      .clear()
      .rect(0, 0, 389, 88, ink)
      .rect(0, 0, 8, 88, 0xffb44c)
      .text(away ? 'FROST CAY' : 'PINE CAY', 24, 11, { scale: 5, color: cream })
      .text(label, 24, 61, { scale: 2 })
      .rect(832, 0, 268, 88, ink)
      .text('WOOD   ' + site.inventory.count('wood'), 1075, 11, { scale: 4, color: cream, align: 'right' })
      .text('CABIN COST   3', 1075, 58, { scale: 2, align: 'right' });
    const home = site.mounted[0];
    if (home) {
      const route = lanes.path([0, 2], [6, 2]);
      head
        .rect(409, 0, 404, 88, ink)
        .text('HP ' + home.state.hp + '/2   ' + (route ? 'DETOUR' : 'BLOCKED'), 611, 13, {
          align: 'center',
          scale: 3,
          color: cream,
        })
        .button('damage', 421, 48, 180, 32, {
          label: 'J HIT',
          scale: 2,
          color: ink,
          background: 0xffaa76,
        })
        .button('repair', 619, 48, 182, 32, {
          label: 'H REPAIR',
          scale: 2,
          color: ink,
          background: 0x8ed6ba,
        });
    }
    bar.clear();
    for (const [i, [key, txt]] of [
      ['jump', 'SPACE BUILD'],
      ['interact', 'E TURN'],
      ['travel', away ? 'N RETURN' : 'N TRAVEL'],
      ['remove', 'X REMOVE'],
      ['load', 'L LOAD'],
    ].entries())
      bar.button(key, i * 222, 0, 212, 66, {
        label: txt,
        color: i ? cream : ink,
        background: i ? ink : cream,
        scale: 3,
      });
  }
  function visit() {
    const x = away ? 20 : 0;
    camera.position.set(x + 6.8, 8.1, 11.35);
    camera.lookAt(x, 0.68, 0);
    sun.target.position.set(x, 0, 0);
    sun.target.updateMatrixWorld();
    sun.position.set(x - 7, 10, 5);
    areas.update([x, 0]);
    site.setActive(!away);
    if (!away && !site.buildings.length) site.preview('cabin', [0, 0], turn);
    paint(away ? 'HOME UNLOADED' : site.buildings.length ? 'CABIN RESTORED' : 'BUILD PREVIEW');
  }
  visit();
  level.onReady(() => {
    ready = true;
  });
  level.onInput('jump', () => {
    if (away) return;
    const result = site.place('cabin', [0, 0], turn);
    if (!result) {
      paint('PLOT OCCUPIED');
      return;
    }
    saved = game.save({ island: 'pine' });
    paint('BUILT AND SAVED');
  });
  level.onInput('interact', () => {
    if (away || site.buildings.length) return;
    turn = (turn + 1) % 4;
    site.preview('cabin', [0, 0], turn);
    paint('TURN ' + turn * 90);
  });
  function change(hp: number) {
    const home = site.mounted[0];
    if (!home) return;
    site.setState(home.id, { hp });
    saved = game.save({ island: 'pine' });
    paint(hp === 2 ? 'FIXED AND SAVED' : 'HIT AND SAVED');
  }
  level.onInput('damage', () => change(1));
  level.onInput('repair', () => change(2));
  level.onInput('remove', () => {
    const home = site.buildings[0];
    if (away || !home) return;
    site.remove(home.id, { refund: true });
    site.preview('cabin', [0, 0], turn);
    paint('REMOVED AND REFUNDED');
  });
  level.onInput('travel', () => {
    away = !away;
    visit();
  });
  level.onInput('load', () => {
    if (!saved) {
      paint('BUILD TO SAVE FIRST');
      return;
    }
    game.load(saved);
    game.levels.go('islands');
  });
  level.inspect('lab', () => {
    const count = (x: number, z: number) => game.physics.overlapSphere([x, 1, z], 0.05).length;
    return {
      visits,
      hp: site.buildings[0]?.state.hp ?? 0,
      scale: level.query('house')[0]?.children[0].scale.y ?? 0,
      route: lanes.path([0, 2], [6, 2])?.length ?? 0,
      covered: lanes.isBlocked(3, 2),
      notice,
      ready,
      active: areas.stats.active,
      pending: areas.stats.running + areas.stats.queued,
      loads,
      landmarks: level.query('landmark').length,
      wood: site.inventory.count('wood'),
      buildings: site.buildings.length,
      turn: site.buildings[0]?.turn ?? turn,
      live: level.query('house').length,
      solid: count(0, 0),
      long: count(0, 1.36),
      side: count(1.36, 0),
    };
  });
});
game.levels.go('islands');
game.start();
