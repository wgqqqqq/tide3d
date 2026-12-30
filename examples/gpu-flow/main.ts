import * as THREE from '@tide3d/three';
import { Bloom, Game, levels, ui, GamePanel, GpuFlow } from '@tide3d/engine';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x030b1b);
const camera = new THREE.OrthographicCamera(-32, 32, 18, -18, 0.1, 50);
camera.position.y = 20;
camera.rotation.x = -Math.PI / 2;
const game = new Game({ systems: [levels, ui], scene, camera, panelInput: true, keys: { Space: 'pause', KeyR: 'restart' } });
game.postProcess = new Bloom({ threshold: 0.4, strength: 1.25, radius: 1.1 });

game.levels.add('crosscurrent', (level) => {
  const random = THREE.MathUtils.seededRandom;
  random(game.seed);
  function band(count: number, emissive: number, length: number, speed?: number) {
    const particles = new Float32Array(count * 4);
    for (let i = 0; i < particles.length; i += 4) {
      const x = 64 * random() - 32;
      const t = (x * Math.PI) / 32;
      const offset = 2 * random() - 1;
      particles[i] = x;
      // The waves are in the initial distribution. Each streak flies in a straight line.
      particles[i + 1] = speed === undefined
        ? 18 * offset
        : Math.sign(speed) * 6 * Math.sin(t) + 2 * Math.sin(2 * t) + 7 * offset ** 3;
      particles[i + 2] = speed ?? 1 + 3 * random();
      particles[i + 3] = speed === undefined ? random() - 0.5 : 0;
    }
    const geometry = level.own(new THREE.PlaneGeometry(0.065, length).rotateX(-Math.PI / 2));
    const material = level.own(new THREE.MeshStandardMaterial({
      color: 0, emissive, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    level.add(mesh);
    return level.own(new GpuFlow({ bounds: [-32, -18, 32, 18], particles }).bind(mesh));
  }

  const flows = [
    band(6_000, 0x184477, 0.15),
    band(2_800, 0x33e5fa, 0.39, 6),
    band(1_200, 0xff9a53, 0.63, -9),
  ];

  let paused = false;
  const bar = new GamePanel(348, 44);
  level.mount(bar, { anchor: 'bottom', margin: 0.04, width: 0.32 });
  function controls() {
    bar.clear()
      .button('pause', 0, 0, 184, 44, {
        label: paused ? 'SPACE  RESUME' : 'SPACE  PAUSE', color: 0x071426, background: 0x94f5ff,
      })
      .button('restart', 192, 0, 156, 44, {
        label: 'R  RESTART', color: 0xffcda1, background: 0x102039,
      });
  }
  controls();
  level.onInput('pause', () => {
    paused = !paused;
    controls();
  });
  level.onTick(() => {
    const restart = game.input.pressed('restart');
    for (const flow of flows) {
      if (restart) flow.restart();
      else if (!paused) flow.step();
    }
  });
  level.inspect('flow', () => ({ paused, ticks: flows.map((flow) => flow.tick) }));
});
game.levels.go('crosscurrent');
game.start();
