import * as T from '@tide3d/three';
import { Game, levels, physics, streamCells, type Body } from '@tide3d/engine';
import { MirroredCircuit } from '@tide3d/engine/kits';
import { amber, box, harbor, ochre, quay, windows } from './port';
import { boom, skiff, waypoint } from './skiff';
import { HarborPass, harborSky } from './tide';

import { Freighters } from './freighters';
import { book, newPort, settle, upgrade } from './operations';
import { HarbourBoard } from './board';

const fleetSize = 48;
let fleet = new MirroredCircuit({ count: fleetSize });
let port = newPort();
let overview = false;
let checkpoint = 0;
let saveDue = false;
const scene = new T.Scene();
const renderer = new T.WebGLRenderer();
renderer.toneMapping = T.ACESFilmicToneMapping;
const camera = new T.PerspectiveCamera(54, 1.6, 0.12, 500);
function resize() {
  const width = Math.floor(Math.min(innerWidth, innerHeight * camera.aspect));
  renderer.setSize(width, Math.floor(width / camera.aspect));
}
resize();
addEventListener('resize', resize);
document.body.appendChild(renderer.domElement);

const game = new Game({
  systems: [levels, physics],
  scene,
  camera,
  renderer,
  saveKey: 'nightport.v2',
  keys: {
    KeyW: 'up',
    KeyA: 'left',
    KeyD: 'right',
    KeyS: 'down',
    Space: 'interact',
    KeyF: 'lamp',
    KeyL: 'windows',
    KeyV: 'depth',
    KeyC: 'channel',
    KeyB: 'book',
    KeyU: 'upgrade',
    KeyP: 'checkpoint',
    KeyM: 'overview',
  },
});
const clock = { value: 0 };
const boat = skiff(),
  marker = waypoint(),
  sky = harborSky(scene, clock);
boat.scale.setScalar(1.12);
scene.add(boat, marker);
const haze = new T.FogExp2(0x39315c, 0.011);
scene.fog = haze;
const lamp = harbor(scene);
const pass = new HarborPass(scene, clock, boat);
game.postProcess = pass;
const board = new HarbourBoard(pass.overlayRoot);
const ships = new Freighters(scene, fleetSize);

game.input.on('overview', () => {
  overview = !overview;
});
game.input.on('channel', () => {
  port.closed = !port.closed;
  saveDue = true;
  board.notify(port.closed ? 'CHANNEL CLOSED / DETOUR' : 'CHANNEL OPEN');
});
game.input.on('upgrade', () => {
  board.notify(upgrade(port));
  saveDue = true;
});
game.input.on('book', () => {
  board.notify(book(port, fleet.stats));
  saveDue = true;
});
game.input.on('checkpoint', () => {
  board.notify('CHECKPOINT SAVED');
  saveDue = true;
});

function toggleLamp() {
  lamp.intensity = lamp.intensity ? 0 : 1450;
}
function toggleWindows() {
  for (const m of windows) m.emissiveIntensity = m.emissiveIntensity ? 0 : 2.3;
}
function cycleDepth() {
  const m = marker.material;
  m.depthFunc =
    m.depthFunc === T.LessEqualDepth
      ? T.AlwaysDepth
      : m.depthFunc === T.AlwaysDepth
        ? T.NeverDepth
        : T.LessEqualDepth;
}
game.input.on('lamp', toggleLamp);
game.input.on('windows', toggleWindows);
game.input.on('depth', cycleDepth);

const gate = boom();
const sparks = new T.Group();
for (let i = 0; i < 48; i++)
  box(sparks, i % 3 ? amber : ochre, 0, 0, 0, 0.075, 0.075, i % 3 ? 0.22 : 0.57);
let broken = false,
  visits = 0,
  inPort = false,
  blocked = 0,
  burst = 0;
let collider: Body | undefined;

function open() {
  collider?.destroy();
  collider = undefined;
  gate.removeFromParent();
}
function close() {
  if (!inPort || collider) return;
  scene.add(gate);
  collider = game.physics.attach(gate, { type: 'static', size: [11.8, 1.2, 0.68] });
}
function path() {
  return game.physics.sweepSphere([boat.position.x, 0.85, boat.position.z], 2.17, [0, 0, -1], {
    maxDistance: 14,
  });
}
function follow() {
  const { x, z } = boat.position;
  haze.density = overview ? 0.004 : 0.011;
  if (overview) {
    camera.position.set(x + 18, 50, z + 38);
    camera.lookAt(x, 0, z - 41);
  } else {
    camera.position.set(x, 3.5, z + 8.18);
    camera.lookAt(x, 1.74, z - 14);
  }
  sky.position.copy(camera.position);
}
game.levels.add('port', (level) => {
  level.persist('boom', {
    save: () => ({ broken }),
    restore: (s: { broken: boolean }) => {
      broken = s.broken;
    },
  });
  level.persist('shipping', {
    save: () => ({ count: fleetSize, ledger: port, fleet: fleet.snapshot() }),
    restore: (s) => {
      if (s.count !== fleetSize) return;
      const resumed = new MirroredCircuit({ count: fleetSize }, s.fleet);
      if (s.ledger.settled !== resumed.stats.deliveries) {
        resumed.dispose();
        throw Error('Ledger and voyage checkpoint disagree');
      }
      fleet.dispose();
      fleet = resumed;
      port = s.ledger;
      checkpoint = resumed.stats.tick;
    },
  });
  const cells = level.own(
    streamCells(
      16,
      1,
      (i, j) => {
        const group = quay(i, j);
        scene.add(group);
        const entrance = i === 0 && j === 0;
        if (entrance) {
          visits++;
          inPort = true;
          if (!broken) close();
        }
        return { group, entrance };
      },
      ({ group, entrance }) => {
        group.removeFromParent();
        if (entrance) {
          inPort = false;
          open();
        }
      },
    ),
  );
  const refresh = () => cells.update(8, boat.position.z + 8);
  refresh();
  follow();
  ships.update(fleet.matrices, camera);
  level.own({
    dispose: () => {
      sparks.removeFromParent();
      ships.dispose();
      board.dispose();
      fleet.dispose();
    },
  });
  level.onTick(({ delta, tick }) => {
    const p = boat.position;
    const [dx, dz] = game.input.axis();
    p.x = T.MathUtils.clamp(p.x + dx * delta * 6, -1.45, 1.45);
    let travel = dz * delta * 12;
    if (travel < 0) {
      const hit = path();
      if (hit && hit.distance <= -travel) {
        travel = -hit.distance;
        blocked++;
      }
    }
    p.z = T.MathUtils.clamp(p.z + travel, -70, 3);
    refresh();
    const t = (clock.value = tick * delta);
    p.y = 0.06 + Math.sin(t * 2.1) * 0.044;
    boat.rotation.set(
      Math.sin(t * 2.8) * 0.019,
      -dx * 0.09,
      -dx * 0.093 + 0.025 * Math.sin(t * 1.6),
    );
    marker.position.z = broken ? -73 : -11.1;
    marker.position.y = 2.02 + Math.sin(t * 2.3) * 0.09;
    lamp.target.position.z = -7 + Math.sin(t * 0.68) * 2;
    if (burst > 0) {
      burst += delta;
      sparks.children.forEach((shard, i) => {
        shard.position.set(
          ((i % 17) - 8) * 0.55 + Math.sin(i) * burst,
          0.97 + burst * ((i % 8) - 9 * burst),
          -10 + Math.cos(i) * burst * 2.7,
        );
        shard.rotation.set(i + burst * 4, burst * 5, i);
      });
      if (burst > 1.06) {
        sparks.removeFromParent();
        burst = 0;
      }
    }
    follow();
    const report = fleet.step(port.closed);
    const reward = settle(port, report, inPort);
    if (reward) {
      board.notify(reward);
      saveDue = true;
    }
    if (saveDue || report.tick % 900 === 0) {
      game.save();
      checkpoint = report.tick;
      saveDue = false;
    }
    const visible = ships.update(fleet.matrices, camera);
    board.update(port, report, broken, overview);
    scene.userData.shipping = {
      ...report,
      ...port,
      visible,
      reflected: ships.reflected,
      submitted: ships.submitted,
      checkpoint,
      overview,
    };
    scene.userData.harbor = { z: p.z, visits, inPort, blocked, broken, ...cells.stats };
  });
});
game.input.on('interact', () => {
  if (!collider || boat.position.z > -4) return;
  open();
  broken = true;
  saveDue = true;
  scene.add(sparks);
  burst = 0.01;
});
game.input.on('restart', () => {
  boat.position.set(0, 0, 0);
  broken = false;
  blocked = 0;
  sparks.removeFromParent();
  burst = 0;
  close();
  fleet.dispose();
  fleet = new MirroredCircuit({ count: fleetSize });
  port = newPort();
  overview = false;
  board.notify('NEW SHIFT');
  saveDue = true;
});
game.load();
game.levels.go('port');
game.start();
