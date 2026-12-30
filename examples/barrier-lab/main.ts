/// <reference path="../skybreak/assets.d.ts" />
import * as T from '@tide3d/three';
import { Game, levels, physics, models, ui, GamePanel, GridNavigator, NavGrid, type SceneInstance } from '@tide3d/engine';
import kit from '../skybreak/kit.glb';
import { estuary } from './estuary';

const scene = new T.Scene();
scene.background = new T.Color(0x095176);
const camera = new T.PerspectiveCamera(36, 1.6, 0.1, 90);
camera.position.set(4.15, 12.1, 13.1);
camera.lookAt(0, 0, 0.57);
const sun = new T.DirectionalLight(0xffdfaf, 2.46);
sun.position.set(-6, 12, 4);
sun.castShadow = true;
Object.assign(sun.shadow.camera, { left: -10, right: 10, bottom: -9, top: 9, near: 0.2, far: 31 });
sun.shadow.camera.updateProjectionMatrix();
scene.add(sun, sun.target, new T.HemisphereLight(0xe6f7ff, 0xbfc8fc, 2));
const game = new Game({
  systems: [levels, physics, models, ui],
  scene,
  camera,
  panelInput: true,
  keys: { KeyA: 'north', KeyB: 'south', KeyU: 'swap' },
});

// A single static GLB, spawned multiple times. The south gate is procedural.
const source = game.loadScene(
  {
    version: 1,
    nodes: [
      {
        id: 'toll',
        asset: 'kit',
        node: 'Buttress',
        at: [0, 0.68, -1],
        scale: [0.81, 1.29, 1.29],
        tags: ['lock'],
      },
    ],
  },
  { kit },
);
game.levels.add('strait', (level) => {
  const { gate, trace, courier, end } = estuary(level);
  const grid = level.own(new NavGrid(13, 7));
  grid.setBlockedCells([0, 1, 3, 4, 6].map((z) => [6, z] as const));
  const route = new GridNavigator(courier, grid, { origin: [-6, -3], speed: 4 });
  const top = new GamePanel(1200, 87);
  const panel = new GamePanel(1200, 68);
  level.mount(top, { anchor: 'top', width: 0.91, margin: 0.04 });
  level.mount(panel, { anchor: 'bottom', width: 0.91, margin: 0.045 });
  const ink = 0x102736,
    gold = 0xffdb72,
    mint = 0x73ffdc;
  top.rect(0, 0, 280, 87, ink).text('LOADING', 22, 27, { scale: 4, color: mint });

  level.whenReady(source, (asset) => {
    level.own(asset);
    const bind = (node: T.Object3D, z: number, enabled: boolean) =>
      level.barrier(node, { grid, cells: [[6, z + 3]], size: [0.8, 1.36, 1.32], enabled });
    const southNode = new T.Group();
    southNode.position.set(0, 0.68, 2);
    level.add(southNode);
    gate(southNode, false);
    const south = bind(southNode, 2, false);
    let section: SceneInstance | undefined;
    let closed = true,
      mounts = 0,
      path: [number, number][] | null = null;
    let crossing = -1;
    function mount() {
      section = asset.spawn(level);
      const node = section.get('toll');
      gate(node, true);
      mounts++;
      return bind(node, -1, closed);
    }
    let north = mount();
    function refresh() {
      if (section) section.get('toll').visible = north.enabled;
      southNode.visible = south.enabled;
      path = grid.path([1, 2], [11, 2]);
      trace(path);
      const status =
        route.status === 'arrived'
          ? 'DELIVERED'
          : route.status === 'moving'
            ? 'IN TRANSIT'
            : !path
              ? 'NO CROSSING'
              : path.length === 11
                ? 'DIRECT'
                : 'DETOUR';
      const accent = path ? mint : 0xff8076;
      top
        .clear()
        .rect(0, 0, 312, 87, ink)
        .rect(0, 0, 7, 87, gold)
        .text('TWIN TIDE', 24, 9, { scale: 5, color: gold, italic: true })
        .text('ISLAND POST   /   12', 24, 58, { scale: 2 })
        .rect(923, 0, 277, 87, ink)
        .text(status, 1178, 12, { scale: 3, color: accent, align: 'right' })
        .text((path ? path.length - 1 : 0) + ' CELLS', 1178, 52, { scale: 2, align: 'right' });
      panel.clear();
      const buttons = [
        ['north', !section ? 'A   OFFLINE' : north.enabled ? 'A   OPEN' : 'A   CLOSE'],
        ['south', south.enabled ? 'B   OPEN' : 'B   CLOSE'],
        ['swap', section ? 'U   UNLOAD' : 'U   MOUNT'],
        ['jump', 'SPACE  SEND'],
        ['restart', 'R   RESET'],
      ];
      buttons.forEach(([action, label], i) =>
        panel.button(action, 242 * i, 0, 232, 68, {
          label,
          scale: 3,
          background: i === 3 ? gold : ink,
          color: i === 3 ? ink : i === 2 ? mint : 0xffffff,
        }),
      );
    }
    function park() {
      route.stop();
      courier.position.set(-5, 1.11, -1);
      crossing = -1;
    }
    const near = (z: number) =>
      Math.abs(courier.position.x) < 1.05 && Math.abs(courier.position.z - z) < 0.9;
    level.onInput('north', () => {
      if (!section || (!closed && near(-1))) return;
      closed = !closed;
      north.setEnabled(closed);
      refresh();
    });
    level.onInput('south', () => {
      if (!south.enabled && near(2)) return;
      south.setEnabled(!south.enabled);
      refresh();
    });
    level.onInput('swap', () => {
      if (section) {
        section.dispose(); // Also retires its barrier, leaving the other bridge untouched.
        section = undefined;
      } else {
        if (closed && near(-1)) return;
        north = mount();
      }
      refresh();
    });
    level.onInput('jump', () => {
      park();
      route.moveTo(5, -1);
      refresh();
    });
    level.onInput('restart', () => {
      park();
      closed = true;
      if (!section) north = mount();
      north.setEnabled(true);
      south.setEnabled(false);
      refresh();
    });
    level.onTick(({ delta, tick }) => {
      const old = route.status;
      route.update(delta);
      if (old !== route.status) refresh();
      if (Math.abs(courier.position.x) < 0.1) crossing = Math.round(courier.position.z + 3);
      courier.position.y = 1.13 + 0.065 * Math.sin(tick * 0.11);
      end.rotation.y = tick * 0.04;
    });
    level.inspect('lab', () => ({
      a: north.enabled,
      b: south.enabled,
      mounted: !!section,
      mounts,
      cells: [grid.isBlocked(6, 2), grid.isBlocked(6, 5)],
      colliders: [-1, 2].map((z) => game.physics.overlapSphere([0, 0.68, z], 0.1).length),
      length: path ? path.length - 1 : 0,
      status: route.status,
      x: courier.position.x,
      crossing,
      locks: level.query('lock').length,
      active: asset.active,
    }));
    park();
    refresh();
  });
});
game.levels.go('strait');
game.start();
