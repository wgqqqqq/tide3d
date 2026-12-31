import * as T from '@tide3d/three';
import { Bloom, Game, levels, type Level } from '@tide3d/engine';

type Blade = { mesh: T.Mesh; phase: number; facing: number; speed: number };

// Each blade is an ordinary scene object. Shared geometry and finishes allow
// the renderer to batch without changing the way the artist builds the scene.
function build(level: Level<'levels'>) {
  const root = level.root;
  const blades: Blade[] = [];
  const bar = level.own(new T.BoxGeometry(0.34, 2.55, 0.19));
  const finishes = [0x00e7ed, 0x1972dc, 0x5933fc, 0xf1259b, 0xff7445, 0xffcf69].map(color =>
    level.own(new T.MeshStandardMaterial({
      color, emissive: color, emissiveIntensity: 0.36, metalness: 0.48, roughness: 0.28,
    })));
  const base = level.own(new T.CylinderGeometry(12.1, 11.65, 0.7, 96));
  const enamel = level.own(new T.MeshStandardMaterial({ color: 0x101637, roughness: 0.27, metalness: 0.33 }));
  const deck = new T.Mesh(base, enamel);
  deck.position.y = -0.37;
  root.add(deck);
  for (const radius of [1.38, 11.68, 11.93]) {
    const rail = new T.Mesh(level.own(new T.TorusGeometry(radius, 0.035, 6, 128)), finishes[5]);
    rail.rotation.x = Math.PI / 2;
    rail.position.y = 0.05;
    root.add(rail);
  }
  const gem = new T.Mesh(level.own(new T.OctahedronGeometry(1.1)), finishes[5]);
  gem.position.y = 2.8;
  root.add(gem);
  for (let ring = 0; ring < 16; ++ring) {
    const radius = 1.85 + 0.63 * ring;
    for (let i = 0; i < 64; ++i) {
      const facing = (i + ring * 0.58) * Math.PI / 32;
      const mesh = new T.Mesh(bar, finishes[Math.floor((15 - ring) / 2.7)]);
      mesh.position.set(radius * Math.sin(facing), 0, radius * Math.cos(facing));
      mesh.scale.x = 0.19 * radius;
      root.add(mesh);
      blades.push({ mesh, facing, phase: ring * 0.73 + 3 * facing, speed: 1.9 + ring * 0.061 });
    }
  }
  return blades;
}

function animate(level: Level<'levels'>, blades: Blade[], useGraph: boolean) {
  if (!useGraph) return (seconds: number) => {
    for (const { mesh, phase, facing, speed } of blades) {
      const wave = seconds * speed + phase;
      mesh.position.y = 1.7 + 1.22 * Math.sin(wave);
      mesh.rotation.y = facing + 1.15 * Math.cos(wave);
    }
  };
  const motion = level.own(new T.SceneBehavior(({ time, transform }) => {
    for (const { mesh, phase, facing, speed } of blades) {
      const wave = time.mul(speed).add(phase);
      transform(mesh, {
        position: { y: wave.sin().mul(1.22).add(1.7) },
        rotation: { y: wave.cos().mul(1.15).add(facing) },
      });
    }
  }));
  return (seconds: number) => motion.update(seconds);
}

export function start(useGraph: boolean) {
  const scene = new T.Scene();
  scene.background = new T.Color(0x04061c);
  const camera = new T.PerspectiveCamera(36, 1.6, 0.1, 100);
  camera.position.set(0, 21, 26);
  camera.lookAt(0, 0.8, 1.8);
  const key = new T.DirectionalLight(0xffefd6, 3.5);
  key.position.set(-6, 12, 4);
  scene.add(key, new T.HemisphereLight(0xd4eaff, 0x8440fa, 1.15));
  const game = new Game({ scene, camera, systems: [levels], keys: { Space: 'reverse' } });
  game.postProcess = new Bloom({ samples: 4, threshold: 0.7, strength: 0.63 });
  game.levels.add('prism', level => {
    const blades = build(level);
    const update = animate(level, blades, useGraph);
    let tick = 0, direction = 1;
    level.inspect('wave', () => ({ tick, direction, count: blades.length }));
    update(0);
    level.onTick(() => {
      if (game.input.pressed('reverse')) direction *= -1;
      tick += direction;
      update(tick / 60);
    });
  });
  game.levels.go('prism');
  game.start();
}
