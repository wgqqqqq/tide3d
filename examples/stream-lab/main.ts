/// <reference path="../skybreak/assets.d.ts" />
import * as T from '@tide3d/three';
import { Game, levels, physics, models, ui, AssetStream, GamePanel, type SceneLayout } from '@tide3d/engine';
import kit from '../skybreak/kit.glb';
import { harbor } from './harbor';

const scene = new T.Scene();
const camera = new T.PerspectiveCamera(38, 1.6, 0.1, 100);
camera.position.set(0, 4.1, 10);
camera.lookAt(0, 1.45, 0);
harbor(scene);
const game = new Game({
  systems: [levels, physics, models, ui],
  scene,
  camera,
  panelInput: true,
  keys: { KeyN: 'next', KeyB: 'fault', KeyD: 'race', KeyT: 'trim', KeyX: 'clear' },
});

function layout(id: string, node: string): SceneLayout {
  return {
    version: 1,
    nodes: [
      {
        id,
        asset: 'kit',
        node,
        at: [0, 1.65, 0],
        scale: [1.4, 1.4, 1.4],
        tags: ['craft'],
        body: { type: 'static', size: [3.6, 1.5, 1.3] },
      },
      ...[-1, 1].map((side) => ({
        id: id + side,
        asset: 'kit',
        node: id === 'east' ? 'Beacon' : 'Buttress',
        at: [side * 3, 0.1, -1] as const,
        scale: [1, 1.08, 1] as const,
      })),
    ],
  };
}

game.levels.add('port', (level) => {
  const capacity = kit.byteLength + 2 * 65536;
  const stream = level.own(new AssetStream({ budgetBytes: capacity }));
  const slot = stream.slot(level);
  let sources = 0,
    decodes = 0,
    stale = 0,
    error = '';
  const bytes = stream.define(
    'kit',
    () => {
      sources++;
      return kit;
    },
    { bytes: kit.byteLength, borrowed: true },
  );
  function dock(key: string, node: string) {
    return stream.define(
      key,
      (data) => {
        decodes++;
        return game.loadScene(layout(key, node), { kit: data });
      },
      { needs: [bytes], bytes: 65536 },
    );
  }
  const east = dock('east', 'Wasp'),
    west = dock('west', 'Archon'),
    fault = dock('bad', 'Missing');
  const head = new GamePanel(1050, 96),
    bar = new GamePanel(1050, 68);
  level.mount(head, { anchor: 'top', width: 0.88, margin: 0.05 });
  level.mount(bar, { anchor: 'bottom', width: 0.88, margin: 0.05 });
  let state = '';
  function paint(label: string) {
    state = label;
    const s = stream.stats;
    const ink = 0x211c46,
      cream = 0xffedbc;
    head
      .clear()
      .text('SUNSET   /   ' + (slot.key ?? 'idle').toUpperCase(), 0, 0, {
        color: ink,
        scale: 5,
        italic: true,
      })
      .text(label, 1, 56, { color: ink, scale: 3 })
      .text('EST   ' + Math.ceil(s.bytes / 1024) + ' KB', 1050, 2, {
        align: 'right',
        color: ink,
        scale: 4,
      })
      .text(s.pinned + ' PINNED   ' + s.evictions + ' EVICTED', 1050, 56, {
        align: 'right',
        color: ink,
        scale: 3,
      });
    bar.clear();
    for (const [i, [id, name]] of [
      ['next', 'N  TRAVEL'],
      ['fault', 'B  FAULT'],
      ['race', 'D  RACE'],
      ['trim', 'T  TRIM'],
      ['clear', 'X  CLEAR'],
    ].entries()) {
      bar.button(id, i * 212, 0, 201, 68, {
        label: name,
        background: i ? ink : cream,
        color: i ? cream : ink,
        scale: 3,
      });
    }
  }
  async function act(action: string) {
    if (state === 'LOADING') return;
    paint('LOADING');
    error = '';
    const next = slot.key === 'east' ? west : east;
    try {
      if (action === 'open') {
        await Promise.all([slot.show(east), west.preload()]);
        paint('WEST PREFETCHED');
      } else if (action === 'fault') {
        await slot.show(fault);
      } else if (action === 'clear') {
        slot.clear();
        stream.budgetBytes = 0;
        paint('UNLOADED');
      } else if (action === 'trim') {
        stream.budgetBytes = 0;
        paint('ACTIVE ONLY');
      } else if (action === 'race') {
        const [first] = await Promise.all([
          slot.show(next),
          slot.show(slot.key === 'east' ? east : west),
        ]);
        if (!first) stale++;
        paint('LATE RESULT DROPPED');
      } else {
        stream.budgetBytes = capacity;
        await slot.show(next);
        paint(next === east ? 'WASP' : 'ARCHON');
      }
    } catch (e) {
      error = String(e);
      paint('LOAD FAILED');
    }
  }
  for (const action of ['next', 'fault', 'race', 'trim', 'clear'])
    level.onInput(action, () => void act(action));
  level.onTick(({ tick }) => {
    if (!slot.current || !slot.key) return;
    const craft = slot.current.get(slot.key).children[0];
    craft.rotation.y = 0.48 * Math.sin(tick / 90);
    craft.position.y = 0.12 * Math.cos(tick / 24);
  });
  level.inspect('lab', () => {
    const hit = game.physics.raycast([0, 1.65, 6], [0, 0, -1], { maxDistance: 10 });
    return {
      state,
      error,
      stale,
      sources,
      decodes,
      ...stream.stats,
      dock: slot.key ?? 'none',
      count: level.query('craft').length,
      solid: !!hit,
      current: !!slot.key && hit?.body === slot.current?.body(slot.key),
    };
  });
  void act('open');
});
game.levels.go('port');
game.start();
