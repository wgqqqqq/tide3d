// Tide3D Forge P0-P5 Integrated Showcase: Waterfront Harbor City District.
// Combines P0/P1 Containers, P2 Cranes/Warehouses/Freighter, P3 Roads/Streetlights/Buildings,
// P4 Coastal Grove/Rocks/Animated Ocean, and P5 TFORGE1 Baked Archive telemetry.
import * as T from '@tide3d/three';
import { Game, GamePanel, SkyDome, StudioLighting, physics, ui } from '@tide3d/engine';
import { Assets, createForgeCache } from '@tide3d/engine/forge';

const scene = new T.Scene();
const camera = new T.PerspectiveCamera(45, 16 / 9, 0.4, 720);
const game = new Game({
  systems: [physics, ui],
  scene,
  camera,
  panelInput: true,
  keys: {
    KeyV: 'view',
    KeyP: 'power',
  },
});

if (game.renderer) {
  game.renderer.toneMapping = T.ACESFilmicToneMapping;
  game.renderer.toneMappingExposure = 1.06;
}

const cache = createForgeCache({
  maxTextureBytes: 128 * 1024 * 1024,
  maxGeometryBytes: 64 * 1024 * 1024,
});

// Twilight coastal sky & warm-vs-cool port illumination
const sky = new SkyDome(scene, camera, {
  zenith: 0x0d1b33,
  horizon: 0xd98a57,
  ground: 0x101c28,
});
scene.fog = new T.FogExp2(0x314357, 0.0021);

const lighting = new StudioLighting(scene, {
  center: new T.Vector3(10, 8, -32),
  radius: 105,
  shadows: true,
  intensity: 0.98,
});
lighting.sun.color.setHex(0xffcca0);
lighting.sun.intensity = 3.0;
lighting.sun.position.set(68, 46, 54);
lighting.sky.color.setHex(0x7caee0);
lighting.sky.groundColor.setHex(0x282628);
lighting.sky.intensity = 1.08;

const rim = new T.DirectionalLight(0x66a3dc, 0.82);
rim.position.set(-55, 24, -40);
scene.add(rim);

const district = Assets.district({
  seed: 2026,
  containers: 240,
  cranes: 2,
  warehouses: 2,
  buildings: 6,
  trees: 48,
  rocks: 16,
  weathering: 0.45,
  wetness: 0.72,
  resolution: 256,
  cache,
});
scene.add(district.root);

const views = [
  { name: 'CITY PORT', pos: [92, 42, 74], target: [8, 8, -36] },
  { name: 'BOULEVARD', pos: [-16, 10, -14], target: [54, 11, -56] },
  { name: 'COASTLINE', pos: [108, 18, 28], target: [42, 4, -22] },
  { name: 'TERMINAL', pos: [12, 24, 34], target: [-38, 6, -34] },
];

let viewIndex = 0;
let powerOn = true;
let elapsed = 0;

function applyView(index: number) {
  viewIndex = ((index % views.length) + views.length) % views.length;
  const v = views[viewIndex]!;
  camera.position.set(v.pos[0]!, v.pos[1]!, v.pos[2]!);
  camera.lookAt(v.target[0]!, v.target[1]!, v.target[2]!);
  camera.updateMatrixWorld(true);
  sky.update(camera);
}
applyView(0);

const hud = new GamePanel(1280, 96);
game.ui.mount(hud, { x: 0.03, y: 0.03, width: 0.94, height: 0.11 });

function paintHud() {
  const snap = cache.snapshot();
  const hitPct = Math.round(snap.hitRate * 100);
  hud
    .clear()
    .rect(0, 0, 8, 96, 0x58c4b8)
    .text('TIDE3D FORGE DISTRICT', 26, 6, { scale: 5, color: 0xf4f7fa })
    .text(
      `BLDG ${district.stats.buildings} / BOXES ${district.stats.containers} / TREES ${district.stats.trees} / CRANES ${district.stats.cranes} / HIT ${hitPct}%`,
      28,
      62,
      { scale: 2, color: 0xa6cbe8 },
    )
    .button('view', 944, 10, 152, 72, {
      label: views[viewIndex]!.name,
      scale: 2,
      color: 0xf4f7fa,
      background: 0x1a3b56,
    })
    .button('power', 1110, 10, 150, 72, {
      label: powerOn ? 'GRID:ON' : 'GRID:OFF',
      scale: 2,
      color: powerOn ? 0xffe2a3 : 0xff7060,
      background: 0x1e2c3a,
    });
}

game.input.on('view', () => {
  applyView(viewIndex + 1);
  paintHud();
});

game.input.on('power', () => {
  powerOn = !powerOn;
  district.setPower(powerOn);
  paintHud();
});

paintHud();

game.onTick(({ delta }) => {
  elapsed += delta;
  district.update(delta, elapsed);
  sky.update(camera);
});

(globalThis as Record<string, unknown>).__tideForgeDistrict = {
  setView(idx: number) {
    applyView(idx);
    paintHud();
  },
  setPower(on: boolean) {
    powerOn = on;
    district.setPower(on);
    paintHud();
  },
  manifest() {
    return cache.exportBakeManifest();
  },
  stats() {
    const snap = cache.snapshot();
    return {
      tick: game.tick,
      view: views[viewIndex]!.name,
      powerOn,
      district: district.stats,
      cacheHits: snap.hits,
      cacheMisses: snap.misses,
      cacheEntries: snap.entries,
      renderer: game.renderer?.info.tide ?? null,
    };
  },
};

game.start();
