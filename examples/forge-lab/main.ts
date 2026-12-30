// Three identical copper flywheels under the same moving light.
import * as T from '@tide3d/three';
import { Game, ui, GamePanel } from '@tide3d/engine';
import { forgeMaps } from './textures';

const scene = new T.Scene();
scene.background = new T.Color(0x08151f);
const camera = new T.OrthographicCamera(-7.5, 7.5, 4.6875, -4.6875, 0.1, 80);
camera.position.set(0, 4, 18);
camera.lookAt(0, 0, 0);
const game = new Game({ systems: [ui], scene, camera, panelInput: true });
const key = new T.DirectionalLight(0xffecd3, 3.2);
const rim = new T.PointLight(0x75daff, 52);
rim.position.set(1, 2, -2);
scene.add(key, rim, new T.HemisphereLight(0xc1f3ff, 0x92644a, 1.7));

const maps = forgeMaps();
for (const map of [maps.normalMap, maps.roughnessMap]) map.repeat.set(3, 1);
const factors = { color: 0xe98146, roughness: 0.92, metalness: 0.78 };
const finishes = [
  new T.MeshStandardMaterial(factors),
  new T.MeshStandardMaterial({ ...factors, normalMap: maps.normalMap }),
  new T.MeshStandardMaterial({ ...factors, ...maps }),
];
const dark = new T.MeshStandardMaterial({ color: 0x254659, roughness: 0.5, metalness: 0.3 });
const brass = new T.MeshStandardMaterial({ color: 0xffbc69, roughness: 0.36, metalness: 0.53 });
const glow = new T.MeshBasicMaterial({ color: 0x72ede1 });
const wheel = new T.TorusGeometry(1.27, 0.57, 48, 112);
const trim = new T.TorusGeometry(1.97, 0.019, 8, 112);
const hub = new T.CylinderGeometry(0.46, 0.56, 0.26, 32);
const bearing = new T.TorusGeometry(0.47, 0.045, 12, 48);
const bolt = new T.CylinderGeometry(0.22, 0.22, 0.3, 6);
const strut = new T.BoxGeometry(2.1, 0.17, 0.18);
const base = new T.CylinderGeometry(1.6, 1.8, 0.32, 64);
const seam = new T.CylinderGeometry(1.68, 1.68, 0.035, 64);
const rotors = finishes.map((finish, i) => {
  const x = (i - 1) * 4.7;
  const rotor = new T.Group();
  rotor.position.set(x, 0.16, 0);
  rotor.rotation.set(-0.12, -0.34, 0);
  rotor.add(new T.Mesh(wheel, finish), new T.Mesh(trim, glow), new T.Mesh(bearing, brass));
  for (let k = 0; k < 3; k++) {
    const spoke = new T.Mesh(strut, dark);
    spoke.rotation.z = (k * Math.PI) / 3;
    spoke.position.z = -0.1;
    rotor.add(spoke);
  }
  const disk = new T.Mesh(hub, dark);
  const nut = new T.Mesh(bolt, brass);
  disk.rotation.x = nut.rotation.x = Math.PI / 2;
  nut.position.z = 0.12;
  rotor.add(disk, nut);
  const plinth = new T.Mesh(base, dark);
  const band = new T.Mesh(seam, glow);
  plinth.position.set(x, -2.13, 0);
  band.position.set(x, -2.14, 0);
  scene.add(rotor, plinth, band);
  return rotor;
});

const title = new GamePanel(1280, 92);
game.ui.mount(title, { x: 0.048, y: 0.058, width: 0.904, height: 0.104 });
const labels = new GamePanel(1500, 95);
game.ui.mount(labels, { x: 0, y: 0.835, width: 1, height: 0.101 });
['SCALAR', 'NORMAL', 'NORMAL + G / B'].forEach((name, i) => {
  const x = 280 + i * 470;
  labels.text('0' + (i + 1), x, 0, { scale: 3, color: 0x72ede1, align: 'center' });
  labels.text(name, x, 44, { scale: 4, align: 'center' });
});
let elapsed = 0;
let paused = false;
function paint() {
  title
    .clear()
    .rect(0, 0, 8, 90, 0xffb370)
    .text('FORGE LAB', 34, 4, { scale: 6 })
    .text('COPPER   /   SURFACE STUDY', 36, 68, { scale: 2, color: 0xffb370 })
    .button('motion', 1010, 5, 270, 80, {
      label: paused ? 'RESUME' : 'PAUSE',
      scale: 4,
      color: 0x72ede1,
      background: 0x143242,
    });
}
function toggle() {
  paused = !paused;
  paint();
}
game.input.on('motion', toggle);
game.input.on('jump', toggle);
paint();
key.position.set(0, 3, 5);
game.onTick(({ delta }) => {
  if (paused) return;
  elapsed += delta;
  key.position.x = 4 * Math.sin(elapsed * 0.7);
  for (const rotor of rotors) rotor.rotation.z = elapsed * 0.22;
});
game.start();
