/// <reference path="../skybreak/assets.d.ts" />
import * as T from '@tide3d/three';
import { Game, levels, physics, models, ui, GamePanel, type SceneInstance, type SceneLayout } from '@tide3d/engine';
import kit from '../skybreak/kit.glb';
import { hangar } from './hangar';

const scene = new T.Scene();
const camera = new T.PerspectiveCamera(38, 1.6, 0.1, 100);
camera.position.set(0, 3.45, 9);
camera.lookAt(0, 1.7, 0);
hangar(scene);
const game = new Game({
  systems: [levels, physics, models, ui],
  scene,
  camera,
  panelInput: true,
  keys: { KeyN: 'swap', KeyX: 'unload', KeyB: 'fault', KeyR: 'reenter' },
});

function exhibit(node: string): SceneLayout {
  const column = (x: number) => ({
    id: x < 0 ? 'port' : 'starboard',
    asset: 'kit',
    node: 'Beacon',
    tags: ['beacon'],
    at: [x, 0, -1.2] as const,
  });
  return {
    version: 1,
    nodes: [
      column(-3.1),
      column(3.1),
      {
        id: 'display',
        asset: 'kit',
        node,
        at: [0, 1.78, 0],
        body: { type: 'static', size: [3.5, 1.5, 1.3] },
      },
    ],
  };
}

let late = 0;
game.levels.add('hangar', (level) => {
  const header = new GamePanel(1080, 84);
  const controls = new GamePanel(1080, 64);
  level.mount(header, { anchor: 'top', width: 0.88, margin: 0.045 });
  level.mount(controls, { anchor: 'bottom', width: 0.88, margin: 0.045 });

  const mint = 0x46ffe0,
    navy = 0x101935,
    gold = 0xffb357;
  let stage: SceneInstance | undefined;
  let model = 'Wasp',
    state = '',
    error = '';
  function show(status: string) {
    state = status;
    const accent = state === 'ERROR' ? gold : mint;
    header
      .clear()
      .rect(0, 0, 6, 84, accent)
      .text('DOCK  09', 23, 0, { scale: 5, italic: true })
      .text('SCENE LAB   /   STATIC GLB', 23, 59, { scale: 2, color: mint })
      .text(status === 'ERROR' ? 'NODE NOT FOUND' : status, 1078, 6, {
        align: 'right',
        scale: 3,
        color: accent,
      })
      .text(status === 'MOUNTED' ? model.toUpperCase() : 'BAY  01', 1078, 43, {
        align: 'right',
        scale: 4,
      });
    controls.clear();
    const first = status === 'ERROR' ? 'RETRY' : stage ? 'SWAP' : 'LOAD';
    for (const [i, [key, label]] of [
      ['swap', 'N  ' + first],
      ['unload', 'X  UNLOAD'],
      ['fault', 'B  FAULT'],
      ['reenter', 'R  REENTER'],
    ].entries()) {
      controls.button(key, i * 273, 0, 261, 64, {
        label,
        background: i ? navy : accent,
        color: i ? 0xffffff : navy,
        scale: 3,
      });
    }
  }

  function unload() {
    stage?.dispose();
    stage = undefined;
    error = '';
  }
  async function load(name: string) {
    if (state === 'LOADING') return;
    unload();
    show('LOADING');
    try {
      const instance = await level.loadScene(exhibit(name), { kit });
      if (!instance || instance.disposed) return;
      stage = instance;
      model = name;
    } catch (e) {
      error = String(e);
      show('ERROR');
      return;
    }
    show('MOUNTED');
  }
  level.onInput('swap', () => void load(stage ? (model === 'Wasp' ? 'Archon' : 'Wasp') : model));
  level.onInput('unload', () => {
    if (state === 'LOADING') return;
    unload();
    show('EMPTY');
  });
  level.onInput('fault', () => void load('MissingPart'));
  level.onInput('reenter', () => {
    // Switch before this new GLB has finished decoding. Only the new level may mount it.
    level.loadScene(exhibit('Archon'), { kit }).then((result) => {
      if (!result) late++;
    });
    game.levels.go('hangar');
  });
  level.onTick(({ tick }) => {
    if (!stage) return;
    const core = stage.get('display').children[0];
    core.rotation.y = 0.42 * Math.sin(tick / 95);
    core.position.y = 0.08 * Math.cos(tick / 21);
  });
  level.inspect('lab', () => {
    const hit = game.physics.raycast([0, 1.78, 6], [0, 0, -1], { maxDistance: 10 });
    return {
      state,
      model,
      error,
      late,
      beacons: level.query('beacon').length,
      display: !!level.find('display'),
      solid: !!hit,
      current: !!stage && hit?.body === stage.body('display'),
    };
  });
  void load(model);
});
game.levels.go('hangar');
game.start();
