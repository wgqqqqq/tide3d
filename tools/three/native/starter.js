// Drag left or right on the left half of the screen, or use the arrow keys.
// Tap the right half or press E to jump.
import * as THREE from '@tide3d/three';
import { Game, physics } from '@tide3d/engine';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x152b49);
const camera = new THREE.OrthographicCamera(-6.4, 6.4, 4, -4, 0.1, 50);
camera.position.set(2, 5, 12);
camera.lookAt(0, 0.4, 0);
scene.add(new THREE.HemisphereLight(0xffffff, 0xbadfff, 2));
const sun = new THREE.DirectionalLight(0xfff1cd, 1.6);
sun.position.set(-3, 6, 4);
scene.add(sun);

const game = new Game({ systems: [physics], scene, camera, touch: true });
const floor = new THREE.Mesh(
  new THREE.BoxGeometry(11, 0.6, 3),
  new THREE.MeshStandardMaterial({ color: 0x149585 }),
);
floor.position.y = -0.3;
const hero = new THREE.Mesh(
  new THREE.BoxGeometry(0.85, 1, 0.85),
  new THREE.MeshStandardMaterial({ color: 0xffc348 }),
);
hero.position.set(-4, 0.5, 0);
scene.add(floor, hero);
game.physics.attach(floor, { type: 'static' });
const body = game.physics.attach(hero, { type: 'dynamic' });

game.input.on('interact', () => {
  if (body.worldPosition[1] < 0.51) body.applyImpulse(0, 6, 0);
});
game.onTick(() => {
  const dir = Number(game.input.held('right')) - Number(game.input.held('left'));
  const x = body.worldPosition[0];
  body.move(dir * x < 4.8 ? dir * 4 : 0, 0);
});
game.start();
