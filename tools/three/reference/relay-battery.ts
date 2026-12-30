// Same fixed-step probe for both hosts. All inventory operations belong to the sample.
import { Game, levels, physics } from '@tide3d/engine';
import * as T from '@tide3d/three';
import { relayBattery } from '../../../examples/relay-battery/relay';

const renderer = new T.WebGLRenderer();
renderer.setSize(640, 400, false);
document.body.appendChild(renderer.domElement);
const scene = new T.Scene();
const camera = new T.PerspectiveCamera(50, 1.6, 0.1, 50);
camera.position.set(0, 0.5, 5);
const game = new Game({ systems: [levels, physics], scene, camera, renderer });
// The red reference remains present, so missing cyan can't pass on a blank frame.
const geometry = new T.BoxGeometry();
const marker = new T.Mesh(geometry, new T.MeshBasicMaterial({ color: 0xff0000 }));
marker.position.set(2, 0.5, 0);
scene.add(marker);
const model = new T.Mesh(geometry, new T.MeshBasicMaterial({ color: 0x00ffff }));
model.position.y = 0.5;
const rows: unknown[] = [];
const host = globalThis as typeof globalThis & { __holdRelay?: boolean };
Object.assign(host, { __tideReplayProbe: rows, __tideAgent: true });
let station: ReturnType<typeof relayBattery>;
game.levels
  .add('camp', (level) => {
    station = relayBattery(level, model);
  })
  .go('camp');
game.start();
function reload() {
  const snapshot = JSON.parse(JSON.stringify(game.save()));
  game.load(snapshot);
  game.levels.go('camp');
  return snapshot.levels.camp['build:tower'].inventory === null;
}
const pad = [0, 0] as const;
let id: string | undefined;
const actions = [
  () => station.preview(pad).ok,
  () => station.reserve() && !station.build(pad),
  () => reload() && station.repair === 'reserved' && station.cancel() && !station.cancel(),
  () => !!(id = station.build(pad)),
  () => reload() && station.relays[0]?.id === id,
  () => !station.reserve(),
  () => !!id && station.dismantle(id),
  () => !!id && !station.dismantle(id),
  () => station.reserve(),
  () => station.finish(),
  () => reload() && !station.cancel() && !station.build(pad),
];
renderer.setAnimationLoop(() => {
  if (rows.length === 6 && host.__holdRelay) return;
  const next = actions[rows.length];
  if (next) {
    const ok = next();
    game.step();
    rows.push([ok, station.available, station.relays.length, station.repair]);
  }
  game.render();
});
