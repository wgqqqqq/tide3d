// Beacon Run · collect the three sunstones before reaching the east gate.
import * as THREE from '@tide3d/three';
import { addPickup, Game, physics, hud } from '@tide3d/engine';
import { island, courier, stone } from './island';

const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(-8, 8, 5, -5, 0.1, 90);
camera.position.set(4, 11, 19);
camera.lookAt(0, 0.99, 0);
const game = new Game({ systems: [physics, hud], scene, camera });

const water = new THREE.MeshStandardMaterial({
  name: 'lagoon',
  color: 0x16b7c5,
  metalness: 0.18,
  roughness: 0.32,
});
const { floor, west, east } = island(scene, water);
for (const object of [floor, west, east]) game.physics.attach(object, { type: 'static' });

const player = courier();
player.name = 'player';
player.position.set(-4.5, 0.5, 0.8);
scene.add(player);
const body = game.physics.attach(player, { type: 'dynamic', size: [0.7, 1, 0.6] });

const gems = [-2.6, 0, 2.6].map((x, i) => {
  const gem = stone();
  gem.name = 'sunstone-' + (i + 1);
  gem.position.set(x, 0.78, 0.8);
  scene.add(gem);
  addPickup(game, gem, { size: [0.46, 0.8, 0.6], onCollect: () => game.hud.set('gems', ++score) });
  return gem;
});

let score = 0;
game.hud.set('gems', score);
game.input.on('jump', () => {
  if (body.worldPosition[1] <= 0.501) body.applyImpulse(0, 6, 0);
});
game.onTick(({ tick }) => {
  const dir = Number(game.input.held('right')) - Number(game.input.held('left'));
  body.move(4 * dir, 0);
  if (dir) player.rotation.y = 0.62 * dir;
  for (const gem of gems) gem.rotation.y = tick * 0.06;
});
game.start();
