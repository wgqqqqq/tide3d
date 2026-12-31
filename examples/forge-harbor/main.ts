// Tide3D Forge P2 Showcase: Parametric Maritime Harbor (Quay Cranes, Warehouses, Freighters & Yard).
// Single TypeScript entry running on WebGPU and Native macOS QuickJS + Metal with Rust PBR synthesis.
import * as T from '@tide3d/three';
import { Game, GamePanel, SkyDome, StudioLighting, physics, ui } from '@tide3d/engine';
import { Assets, createForgeCache } from '@tide3d/engine/forge';

const scene = new T.Scene();
const camera = new T.PerspectiveCamera(44, 16 / 9, 0.4, 650);
const game = new Game({
  systems: [physics, ui],
  scene,
  camera,
  panelInput: true,
  keys: {
    KeyV: 'view',
    KeyC: 'cranes',
    KeyP: 'power',
    KeyB: 'bays',
  },
});

if (game.renderer) {
  game.renderer.toneMapping = T.ACESFilmicToneMapping;
  game.renderer.toneMappingExposure = 1.06;
}

const cache = createForgeCache({
  maxTextureBytes: 96 * 1024 * 1024,
  maxGeometryBytes: 48 * 1024 * 1024,
});

// --- Harbor dusk lighting & sky ---
const sky = new SkyDome(scene, camera, {
  zenith: 0x10223b,
  horizon: 0xd9925f,
  ground: 0x14202c,
});
scene.fog = new T.FogExp2(0x3a4d61, 0.0024);

const lighting = new StudioLighting(scene, {
  center: new T.Vector3(0, 6, -24),
  radius: 85,
  shadows: true,
  intensity: 1.0,
});
lighting.sun.color.setHex(0xffd2a1);
lighting.sun.intensity = 3.2;
lighting.sun.position.set(55, 42, 46);
lighting.sky.color.setHex(0x7fb0e0);
lighting.sky.groundColor.setHex(0x2e2a28);
lighting.sky.intensity = 1.1;

const fill = new T.DirectionalLight(0x6ba6db, 0.85);
fill.position.set(-48, 22, -32);
scene.add(fill);

// --- Parametric Harbor Composition (P2 L3 API) ---
const harbor = Assets.harbor({
  seed: 2026,
  warehouses: 3,
  cranes: 3,
  containers: 480,
  freighters: 2,
  weathering: 0.45,
  wetness: 0.72,
  resolution: 256,
  cache,
});
scene.add(harbor.root);

// Initial dramatic crane staging
harbor.cranes[0]?.setTrolley(0.76, { immediate: true }).setHoist(0.32, { immediate: true });
harbor.cranes[1]?.setTrolley(0.54, { immediate: true }).setHoist(0.58, { immediate: true });
harbor.cranes[2]?.setTrolley(0.84, { immediate: true }).setHoist(0.24, { immediate: true });
harbor.warehouses[0]?.setBayOpen(0.75);
harbor.containers[0]?.setDoorAngle(1.85, 2.15);

const views = [
  { name: 'OVERVIEW', pos: [74, 34, 58], target: [-4, 6, -26] },
  { name: 'QUAY/SHIP', pos: [38, 16, 40], target: [-10, 8, 2] },
  { name: 'WAREHOUSE', pos: [22, 6.8, -104], target: [-6, 4.2, -128] },
  { name: 'YARD/CRAN', pos: [-54, 24, -18], target: [6, 5, -48] },
];

let viewIndex = 0;
let cranePose = 0;
let powerOn = true;
let baysOpen = true;
let elapsed = 0;

function applyView(idx: number) {
  viewIndex = ((idx % views.length) + views.length) % views.length;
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
  const totalMb = (snap.materialBytes / (1024 * 1024)).toFixed(1);
  const hitPct = Math.round(snap.hitRate * 100);
  hud
    .clear()
    .rect(0, 0, 8, 96, 0xd48d28)
    .text('TIDE3D FORGE HARBOR', 26, 6, { scale: 5, color: 0xf4f7fa })
    .text(
      `CRANES ${harbor.stats.cranes} / SHIPS ${harbor.stats.freighters} / WH ${harbor.stats.warehouses} / BOXES ${harbor.stats.containers} / TEX ${totalMb}MB / HIT ${hitPct}%`,
      28,
      62,
      { scale: 2, color: 0xa6cbe8 },
    )
    .button('view', 820, 10, 140, 72, {
      label: views[viewIndex]!.name.slice(0, 8),
      scale: 2,
      color: 0xf4f7fa,
      background: 0x1a3b56,
    })
    .button('cranes', 974, 10, 140, 72, {
      label: 'CRANE OP',
      scale: 2,
      color: 0xf4f7fa,
      background: 0x2a5648,
    })
    .button('power', 1128, 10, 132, 72, {
      label: powerOn ? 'PWR:ON' : 'PWR:OFF',
      scale: 2,
      color: powerOn ? 0xffe2a3 : 0xff7060,
      background: 0x1e2c3a,
    });
}

game.input.on('view', () => {
  applyView(viewIndex + 1);
  paintHud();
});

game.input.on('cranes', () => {
  cranePose = (cranePose + 1) % 3;
  harbor.cranes.forEach((c, i) => {
    c.setTrolley(cranePose === 0 ? 0.78 : cranePose === 1 ? 0.28 : 0.62);
    c.setHoist(cranePose === 1 ? 0.72 : 0.25 + (i % 2) * 0.2);
  });
  paintHud();
});

game.input.on('power', () => {
  powerOn = !powerOn;
  for (const w of harbor.warehouses) w.setPower(powerOn);
  for (const f of harbor.freighters) f.setPower(powerOn);
  for (const c of harbor.cranes) c.setPower(powerOn);
  paintHud();
});

game.input.on('bays', () => {
  baysOpen = !baysOpen;
  for (const w of harbor.warehouses) {
    if (baysOpen) w.openBays();
    else w.closeBays();
  }
  paintHud();
});

paintHud();

game.onTick(({ delta }) => {
  elapsed += delta;
  harbor.update(delta, elapsed);
  sky.update(camera);
});

(globalThis as Record<string, unknown>).__tideForgeHarbor = {
  setView(index: number) {
    applyView(index);
    paintHud();
  },
  setPower(on: boolean) {
    powerOn = on;
    for (const w of harbor.warehouses) w.setPower(powerOn);
    for (const f of harbor.freighters) f.setPower(powerOn);
    for (const c of harbor.cranes) c.setPower(powerOn);
    paintHud();
  },
  stats() {
    const snap = cache.snapshot();
    return {
      tick: game.tick,
      view: views[viewIndex]!.name,
      powerOn,
      harbor: harbor.stats,
      cacheHits: snap.hits,
      cacheMisses: snap.misses,
      materialBytes: snap.materialBytes,
      renderer: game.renderer?.info.tide ?? null,
    };
  },
};

game.start();
