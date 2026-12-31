// Tide3D Forge P0/P1 Showcase: Realistic Procedural ISO Shipping Container & 1,000-Container Yard.
// Single TypeScript entry running identically on WebGPU and macOS Native QuickJS + Metal.
import * as T from '@tide3d/three';
import { Game, GamePanel, SkyDome, StudioLighting, physics, ui } from '@tide3d/engine';
import { Assets, Materials, Parts, createForgeCache } from '@tide3d/engine/forge';

const scene = new T.Scene();
const camera = new T.PerspectiveCamera(42, 16 / 9, 0.15, 420);
const game = new Game({
  systems: [physics, ui],
  scene,
  camera,
  panelInput: true,
  keys: {
    KeyE: 'doors',
    KeyV: 'view',
    KeyL: 'lod',
  },
});

if (game.renderer) {
  game.renderer.toneMapping = T.ACESFilmicToneMapping;
  game.renderer.toneMappingExposure = 1.08;
}

const cache = createForgeCache({
  maxTextureBytes: 96 * 1024 * 1024,
  maxGeometryBytes: 48 * 1024 * 1024,
});

// --- Harbor dusk/golden-hour sky, atmospheric mist & studio IBL + shadows ---
const sky = new SkyDome(scene, camera, {
  zenith: 0x162b45,
  horizon: 0xd99b6a,
  ground: 0x1c252f,
});
scene.fog = new T.FogExp2(0x45586b, 0.0042);

const lighting = new StudioLighting(scene, {
  center: new T.Vector3(0, 1.5, 0),
  radius: 24,
  shadows: true,
  intensity: 1.05,
});
lighting.sun.color.setHex(0xffd7ad);
lighting.sun.intensity = 3.4;
lighting.sun.position.set(16, 14, 18);
lighting.sky.color.setHex(0x88b8e6);
lighting.sky.groundColor.setHex(0x3a322c);
lighting.sky.intensity = 1.15;

// Cool dockside rim/fill light to separate steel corrugations & wet specular edges
const rimLight = new T.DirectionalLight(0x74b5e8, 0.95);
rimLight.position.set(-14, 9, -12);
scene.add(rimLight);

// --- Weathered wet concrete port apron ---
const apronMat = Materials.weatheredConcrete({
  color: '#676d73',
  cracks: 0.32,
  grime: 0.42,
  wetness: 0.68,
  resolution: 256,
  repeat: [60, 60],
  seed: 3026,
  cache,
});
const apron = new T.Mesh(new T.PlaneGeometry(360, 360), apronMat);
apron.rotation.x = -Math.PI / 2;
apron.receiveShadow = true;
scene.add(apron);

// --- Hero 40ft Shipping Container (P0/P1 close-up acceptance target) ---
const hero = Assets.container({
  length: 12,
  width: 2.44,
  height: 2.59,
  color: '#235A82',
  accentColor: '#e8a23b',
  rust: 0.36,
  wear: 0.62,
  scratches: 0.42,
  rustStreaks: 0.54,
  dust: 0.18,
  wetness: 0.82,
  logo: 'TIDE SHIPPING',
  serial: 'TIDU 482915',
  doors: 'interactive',
  collider: 'auto',
  lod: 'auto',
  resolution: 256,
  seed: 42,
  cache,
});
hero.root.position.set(0, 0, 0);
scene.add(hero.root);
hero.attachPhysics(game);

// Grounded concrete timber sleepers under the hero container so it sits with heavy dock weight
const sleeperGeo = new T.BoxGeometry(0.32, 0.04, 2.7);
const sleeperMat = Materials.rubber({ color: '#1b1e22', wear: 0.5, dust: 0.25, resolution: 64, seed: 44, cache });
for (const sx of [-5.5, 0, 5.5]) {
  const pad = new T.Mesh(sleeperGeo, sleeperMat);
  pad.position.set(sx, 0.02, 0);
  pad.receiveShadow = true;
  scene.add(pad);
}

// --- Companion 20ft Oxide-Red Container beside the hero (open doors showing interior floor) ---
const companion = Assets.container({
  length: 6.06,
  width: 2.44,
  height: 2.59,
  color: '#823125',
  accentColor: '#f0c64e',
  rust: 0.48,
  wear: 0.68,
  wetness: 0.72,
  logo: 'NORTHSEA LINE',
  serial: 'NSLU 219044',
  doors: 'open',
  collider: 'auto',
  resolution: 256,
  seed: 108,
  cache,
});
companion.root.position.set(-2.6, 0, -5.8);
companion.root.rotation.y = 0.24;
scene.add(companion.root);
companion.attachPhysics(game);

// --- L2 Industrial Props: steel I-beam skid & pipe rack in foreground ---
const beamA = Parts.steelBeam({ length: 4.5, width: 0.22, height: 0.26, profile: 'I', cache });
beamA.position.set(5.4, 0.13, 3.6);
beamA.rotation.y = -0.35;
const pipeA = Parts.pipe({ radius: 0.14, length: 4.2, flanges: true, cache });
pipeA.position.set(5.6, 0.41, 3.45);
pipeA.rotation.y = -0.35;
scene.add(beamA, pipeA);

// --- P1 Scale Proof: 1,000-Container Maritime Yard positioned behind the dock apron ---
const yard = Assets.containerYard({
  count: 1000,
  seed: 2026,
  maxStack: 4,
  rowsPerBay: 6,
  rust: 0.36,
  wear: 0.56,
  wetness: 0.65,
  resolution: 256,
  decals: true,
  interactiveCount: 0,
  cache,
});
yard.root.position.set(0, 0, -86);
scene.add(yard.root);

// --- Camera presets for close-up inspection, rear doors, and 1,000-container yard ---
const views = [
  { name: 'HERO 3/4', pos: [10.6, 3.2, 9.4], target: [0.6, 1.35, -0.2] },
  { name: 'REAR DOORS', pos: [11.6, 1.95, 3.4], target: [5.4, 1.3, 0.0] },
  { name: 'SIDE DETAIL', pos: [1.2, 1.65, 6.4], target: [-0.2, 1.35, 1.1] },
  { name: 'YARD 1000', pos: [54, 34, 24], target: [0, 3.5, -72] },
];
let viewIndex = 0;
let lodOverride: 0 | 1 | 2 = 0;

function applyView(index: number) {
  viewIndex = ((index % views.length) + views.length) % views.length;
  const v = views[viewIndex]!;
  camera.position.set(v.pos[0]!, v.pos[1]!, v.pos[2]!);
  camera.lookAt(v.target[0]!, v.target[1]!, v.target[2]!);
  camera.updateMatrixWorld(true);
  sky.update(camera);
}
applyView(0);

// --- Interactive HUD Panel ---
const hudPanel = new GamePanel(1280, 96);
game.ui.mount(hudPanel, { x: 0.03, y: 0.03, width: 0.94, height: 0.11 });

function paintHud() {
  const snap = cache.snapshot();
  const totalTexMb = ((yard.stats.totalTextureBytes + hero.stats.textureBytes) / (1024 * 1024)).toFixed(1);
  const hitPct = Math.round(snap.hitRate * 100);
  const viewLabel = views[viewIndex]!.name;
  const doorLabel = hero.doorsOpen ? 'OPEN' : 'SHUT';
  hudPanel
    .clear()
    .rect(0, 0, 8, 96, 0xe8a23b)
    .text('TIDE3D FORGE', 26, 6, { scale: 5, color: 0xf4f7fa })
    .text(
      `CONTAINERS ${yard.count + 2} / TEX ${totalTexMb}MB / HIT ${hitPct}% / VIEW ${viewLabel} / LOD${lodOverride}`,
      28,
      62,
      { scale: 2, color: 0xa6cbe8 },
    )
    .button('doors', 820, 10, 140, 72, {
      label: `DOOR:${doorLabel}`,
      scale: 2,
      color: 0xf4f7fa,
      background: hero.doorsOpen ? 0x2a6648 : 0x1a3b56,
    })
    .button('view', 974, 10, 140, 72, {
      label: 'NEXT VIEW',
      scale: 2,
      color: 0xf4f7fa,
      background: 0x1a3b56,
    })
    .button('lod', 1128, 10, 132, 72, {
      label: `LOD ${lodOverride}`,
      scale: 2,
      color: 0xe8a23b,
      background: 0x1e2c3a,
    });
}

game.input.on('doors', () => {
  hero.toggleDoors();
  paintHud();
});

game.input.on('view', () => {
  applyView(viewIndex + 1);
  paintHud();
});

game.input.on('lod', () => {
  lodOverride = ((lodOverride + 1) % 3) as 0 | 1 | 2;
  hero.setLod(lodOverride);
  yard.setLod(lodOverride === 2 ? 'far' : 'near');
  paintHud();
});

paintHud();

game.onTick(({ delta }) => {
  hero.update(delta);
  companion.update(delta);
  sky.update(camera);
});

// Export inspection helpers for automated dual-host verification (tree-shaken if unused).
const forgeDemo = {
  setView(index: number) {
    applyView(index);
    paintHud();
  },
  setDoors(open: boolean) {
    if (open) hero.setDoorAngle(1.95, 2.25);
    else hero.setDoorAngle(0, 0);
    paintHud();
  },
  setLod(tier: 0 | 1 | 2) {
    lodOverride = tier;
    hero.setLod(tier);
    yard.setLod(tier === 2 ? 'far' : 'near');
    paintHud();
  },
  stats() {
    const snap = cache.snapshot();
    return {
      tick: game.tick,
      view: views[viewIndex]!.name,
      lod: hero.lod,
      doorsOpen: hero.doorsOpen,
      heroTriangles: hero.stats.lodTriangles,
      heroTextureBytes: hero.stats.textureBytes,
      yardCount: yard.count,
      yardBatches: yard.stats.drawBatches,
      yardTextureBytes: yard.stats.totalTextureBytes,
      yardNaiveTextureBytes: yard.stats.naiveTextureBytes,
      yardMemorySavingsRatio: Math.round(yard.stats.memorySavingsRatio),
      cacheHits: snap.hits,
      cacheMisses: snap.misses,
      cacheEntries: snap.entries,
      renderer: game.renderer?.info.tide ?? null,
    };
  },
};

(globalThis as Record<string, unknown>).__tideForgeDemo = forgeDemo;
game.start();
