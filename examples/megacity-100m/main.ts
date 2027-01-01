import * as T from '@tide3d/three';
import { Game, GamePanel, levels, ui } from '@tide3d/engine';
import { CELL_SIZE, createMegacity, generateCityBuildings } from './city';

const camera = new T.PerspectiveCamera(52, 1.6, 0.5, 520);
const game = new Game({
  scene: new T.Scene(),
  camera,
  systems: [levels, ui],
  keys: {
    KeyA: 'left',
    ArrowLeft: 'left',
    KeyD: 'right',
    ArrowRight: 'right',
    KeyW: 'up',
    ArrowUp: 'up',
    KeyS: 'down',
    ArrowDown: 'down',
    KeyC: 'cruise',
    KeyR: 'restart',
  },
});

const { input } = game;
const buildings = generateCityBuildings();

game.levels.add('city', (level) => {
  const s = { x: 0, z: 0, step: 0, cruise: true };

  game.scene.background = new T.Color(0x0f1a28);
  game.scene.fog = new T.Fog(0x0f1a28, 120, 440);

  const hemi = new T.HemisphereLight(0xaad4ff, 0x263140, 1.0);
  const sun = new T.DirectionalLight(0xfff1d6, 2.35);
  sun.position.set(85, 135, 65);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, {
    left: -80,
    right: 80,
    top: 80,
    bottom: -80,
    near: 10,
    far: 300,
  });
  level.add(hemi, sun, sun.target);

  // Metropolis ground apron (1,400 m x 1,400 m)
  const groundGeo = level.own(new T.PlaneGeometry(1400, 1400));
  groundGeo.rotateX(-Math.PI / 2);
  const groundMat = level.own(
    new T.MeshStandardMaterial({ color: 0x1a222d, roughness: 0.94, metalness: 0.05 }),
  );
  const ground = new T.Mesh(groundGeo, groundMat);
  ground.receiveShadow = true;
  level.add(ground);

  const city = level.own(createMegacity(buildings));
  level.add(city.root);

  const hud = new GamePanel(360, 56);
  level.mount(hud, { anchor: 'top-left', width: 360 / 640, margin: 0.03 });
  let hudKey = '';

  function focusPos(): [number, number] {
    return [s.x / 10, s.z / 10];
  }

  function present() {
    const [fx, fz] = focusPos();
    // Place partition LOD0 focus slightly ahead of camera so foreground block is full >=10k-tri LOD0
    city.update([fx, fz - 16]);
    city.pump(2);
    camera.position.set(fx, 64, fz + 52);
    camera.lookAt(fx, 14, fz - 36);
    sun.position.set(fx + 85, 135, fz + 65);
    sun.target.position.set(fx, 0, fz - 16);
    sun.target.updateMatrixWorld();

    const stats = city.summary();
    const srcM = (stats.sourceTriangles / 1_000_000).toFixed(1);
    const resK = Math.round(stats.residentTriangles / 1000);
    const l1 = `10K BLDG  ${srcM}M SRC`;
    const l2 = `RES ${resK}K TRIS  L0:${stats.lod0Cells} L1:${stats.lod1Cells} L2:${stats.lod2Cells}`;
    if (hudKey !== l1 + l2) {
      hudKey = l1 + l2;
      hud.clear().rect(0, 0, 360, 56, 0x0d1724).rect(0, 0, 4, 56, 0x58c4ff);
      hud.text(l1, 12, 8, { color: 0xf4f8ff, scale: 2 });
      hud.text(l2, 12, 34, { color: 0x58c4ff, scale: 1 });
    }
  }

  level.inspect('megacity', () => {
    const [fx, fz] = focusPos();
    return {
      step: s.step,
      focus: [fx, fz],
      cellX: Math.floor((fx + 640) / CELL_SIZE),
      cellZ: Math.floor((fz + 640) / CELL_SIZE),
      bc7ArchiveBytes: city.bc7ArchiveBytes,
      archetypes: city.archetypes.map((a) => ({
        name: a.name,
        lod0Tris: a.lod0Tris,
        lod1Tris: a.lod1Tris,
      })),
      ...city.inspect(camera),
    };
  });

  level.onTick(() => {
    if (input.pressed('restart')) {
      game.restart(null);
      game.levels.go('city');
      return;
    }
    if (input.pressed('cruise')) s.cruise = !s.cruise;

    const [ax, az] = input.axis();
    if (ax !== 0 || az !== 0) {
      s.cruise = false;
      s.x = T.MathUtils.clamp(s.x + Math.round(ax * 16), -4800, 4800);
      s.z = T.MathUtils.clamp(s.z + Math.round(az * 16), -4800, 4800);
    } else if (s.cruise) {
      const t = s.step / 60;
      s.x = Math.round(Math.sin(t * 0.22) * 3200);
      s.z = Math.round(Math.cos(t * 0.16) * 2800);
    }
    s.step++;
    present();
  });

  present();
});

game.levels.go('city');
game.start();
