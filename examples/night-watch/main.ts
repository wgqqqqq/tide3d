// One game entry for QuickJS on native hosts and the browser on WebGPU.
import * as THREE from '@tide3d/three';
import { addPickup, Goals, Game, levels, physics, hud, type Body } from '@tide3d/engine';
import { harbor, spark } from './harbor';

const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(-9, 9, 5.625, -5.625, 0.1, 80);
camera.position.set(1.8, 14, 19);
camera.lookAt(0, 0.52, 0);
const goals = new Goals();
const game = new Game({ systems: [levels, physics, hud], progress: goals, scene, camera, touch: true, saveKey: 'night-watch.v2' });
const { hero, npc, illuminate } = harbor(game);

const spawn = [-5, 1.45];
const lights = [
  [-3, 1.45],
  [0, -0.9],
  [2.8, 1.45],
];
type Checkpoint = { collected: string[]; position: number[] };
goals.add('sparks', { target: lights.length }).add('beacon');
const initial = {
  version: 2 as const,
  progress: { sparks: 0, beacon: 0 },
  data: { collected: [], position: spawn },
};
let checkpoint: Checkpoint;
try {
  checkpoint = game.load<Checkpoint>() ?? initial.data;
} catch {
  checkpoint = game.load(initial)!;
}
const collected = new Set(checkpoint.collected);
hero.position.set(checkpoint.position[0], 0.5, checkpoint.position[1]);
const player = game.physics.attach(hero, { type: 'dynamic', size: [0.66, 1, 0.62] });
const items = lights.map(([x, z], i) => {
  const item = game.assets.spawn('spark', spark);
  item.name = 'spark-' + i;
  item.position.set(x, 0.78, z);
  scene.add(item);
  return item;
});

const sensors = new Map<string, Body>();
function restore() {
  for (const item of items) {
    item.visible = !collected.has(item.name);
    if (item.visible && !sensors.has(item.name)) {
      sensors.set(
        item.name,
        addPickup(game, item, { size: [0.65, 0.88, 0.65], onCollect: collect }),
      );
    }
  }
  game.hud.set('sparks', collected.size);
  illuminate(goals.complete('beacon'));
}
restore();

function save() {
  const [x, , z] = player.worldPosition;
  game.save({ collected: [...collected], position: [x, z] });
}
function restart() {
  game.load(initial);
  collected.clear();
  player.teleport(spawn[0], 0.5, spawn[1]);
  restore();
  game.save(initial.data);
}
function collect({ object }: Body) {
  sensors.delete(object.name);
  collected.add(object.name);
  game.hud.set('sparks', goals.advance('sparks'));
  save();
}

game.actors.add(npc, {
  path: [
    [4.25, 0.02, -0.65],
    [5.3, 0.02, -0.65],
  ],
  speed: 0.72,
  radius: 2,
  onInteract() {
    if (!goals.complete('sparks')) return;
    goals.advance('beacon');
    illuminate(true);
    save();
  },
});
game.input.on('interact', () => {
  if (goals.complete('beacon')) restart();
  else game.actors.interact(hero);
});
game.input.on('restart', restart);
game.input.on('jump', () => {
  if (player.worldPosition[1] < 0.51) player.applyImpulse(0, 6, 0);
});
game.onTick(({ tick }) => {
  const held = (action: string) => Number(game.input.held(action));
  const x = held('right') - held('left'),
    z = held('down') - held('up');
  const speed = 4.2 / Math.max(1, Math.hypot(x, z));
  player.move(x * speed, z * speed);
  if (x || z) hero.rotation.y = Math.atan2(x, z);
  for (const item of items) item.rotation.y = tick * 0.047;
});
game.start();
