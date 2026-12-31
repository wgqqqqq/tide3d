// Meridian — one scene, two interchangeable quality settings.
import * as T from '@tide3d/three/webgpu';
import { PlanarReflection } from '@tide3d/engine';
import {
  AutoExposurePass,
  DynamicResolution,
  EffectComposer,
  FilmPass,
  MotionBlurPass,
  OutputPass,
  RenderPass,
  TemporalAAPass,
  UnrealBloomPass,
  VolumetricFog,
} from '@tide3d/engine/composer';

const renderer = new T.WebGPURenderer();
renderer.shadowMap.enabled = true;
document.body.appendChild(renderer.domElement);
const scene = new T.Scene();
scene.background = new T.Color(0x14263f);
const camera = new T.PerspectiveCamera(46, 1.6, 0.08, 80);
const sun = new T.DirectionalLight(0xa2d2ff, 5.4);
sun.position.set(8, 7, -5);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, {
  left: -10,
  right: 10,
  top: 10,
  bottom: -10,
  near: 0.3,
  far: 35,
});
sun.shadow.camera.updateProjectionMatrix();
sun.shadow.radius = 8;
sun.shadow.normalBias = 0.025;
const fire = new T.PointLight(0xff6520, 22, 8);
fire.position.set(0, 1.9, 1);
scene.add(sun, sun.target, fire, new T.HemisphereLight(0x9fc7f7, 0x725b5f, 0.84));

// Reproducible mineral grain, shared by the masonry and the floating mineral.
const pixels = new Uint8Array(128 * 128 * 4);
let seed = 731;
for (let i = 0; i < 128 * 128; i++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  const x = i % 128,
    y = i >> 7;
  const ridge = Math.sin(x * 0.073 + y * 0.076 + Math.cos(y * 0.27) + Math.sin(x * 0.25));
  const value = Math.round(85 + (104 * seed) / 4294967296 + 53 * ridge * ridge);
  pixels.set([value, value, value, 255], i * 4);
}
const grain = new T.DataTexture(pixels, 128, 128);
grain.wrapS = grain.wrapT = T.RepeatWrapping;
grain.generateMipmaps = true;
grain.magFilter = T.LinearFilter;
grain.minFilter = T.LinearMipmapLinearFilter;
grain.needsUpdate = true;
const stone = new T.MeshStandardMaterial({ color: 0x495569, roughness: 0.72, map: grain });
const basalt = new T.MeshStandardMaterial({ color: 0x152536, roughness: 0.51, map: grain });
const brass = new T.MeshStandardMaterial({ color: 0xba7538, roughness: 0.26, metalness: 0.68 });
const ember = new T.MeshStandardMaterial({
  color: 0xffc175,
  emissive: 0xff630e,
  emissiveIntensity: 6,
});
const ice = new T.MeshStandardMaterial({
  color: 0x83ebff,
  emissive: 0x50c5ff,
  emissiveIntensity: 3,
});
const cube = new T.BoxGeometry();
function place(geometry: T.BufferGeometry, material: T.Material, x: number, y: number, z: number) {
  const mesh = new T.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.receiveShadow = true;
  mesh.castShadow = material !== ember && material !== ice;
  scene.add(mesh);
  return mesh;
}
function slab(m: T.Material, x: number, y: number, z: number, w: number, h: number, d: number) {
  const mesh = place(cube, m, x, y, z);
  mesh.scale.set(w, h, d);
  return mesh;
}
// A changing ripple field drives the material, keeping all light sources live.
const phase = T.uniform(0);
const waves = T.positionWorld.z
  .mul(18)
  .add(T.positionWorld.x.mul(3))
  .add(phase)
  .sin()
  .add(T.positionWorld.x.mul(4).sub(T.positionWorld.z.mul(24)).sin().mul(0.72));
const pool = new T.MeshStandardNodeMaterial({
  color: 0x1f3645,
  roughnessNode: waves.mul(0.035).add(0.105),
  metalness: 0.48,
  worldNormalNode: T.vec3(waves.mul(0.018), 1, waves.mul(0.034)),
  planarReflectionNode: T.float(0.95),
});
const water = place(new T.PlaneGeometry(7, 28), pool, 0, 0, 1);
water.rotation.x = -Math.PI / 2;
water.castShadow = false;
for (const side of [-1, 1]) {
  for (let i = -6; i <= 5; i++) {
    const z = i * 2;
    slab(basalt, 5.55 * side, -0.08, z, 4.1, 0.4, 1.973);
    slab(brass, 3.54 * side, 0.13, z, 0.073, 0.025, 1.95);
    slab(ice, 3.7 * side, 0.115, z, 0.021, 0.026, 1.72);
    if (i % 2 === 0) continue;
    slab(stone, 4.7 * side, 4, z, 1.03, 8, 1.02);
    slab(basalt, 4.7 * side, 0.68, z, 1.34, 1.22, 1.34);
    slab(brass, 4.7 * side, 1.35, z, 1.36, 0.1, 1.36);
    slab(brass, 4.7 * side, 6.4, z, 1.17, 0.18, 1.18);
    slab(ember, 4.18 * side, 3.27, z, 0.044, 3.17, 0.06);
    for (const offset of [-0.41, -0.26, 0.26, 0.41]) {
      slab(basalt, 4.17 * side, 3.87, z + offset, 0.08, 5.02, 0.065);
      slab(basalt, 4.7 * side + offset, 3.87, z + 0.52, 0.065, 5.02, 0.08);
    }
    for (const h of [1.55, 5.96, 6.15]) {
      slab(brass, 4.7 * side, h, z, 1.2, 0.032, 1.2);
    }
    slab(basalt, 4.7 * side, 6.92, z, 1.55, 0.86, 1.55);
    slab(stone, side * 3.6, 7.8, z, 4.6, 0.55, 1.3);
  }
  for (let i = 0; i < 21; i++) {
    const height = 2 + 5 * (0.5 + 0.5 * Math.sin(i * 19 + side * 9));
    slab(stone, side * (1.3 + 0.59 * i), height / 2, -10 - (i % 3) * 0.5, 0.53, height, 1.2);
  }
}
for (let i = 0; i < 5; i++) {
  const radius = 2.18 - i * 0.21;
  place(
    new T.CylinderGeometry(radius, radius, 0.19, 72),
    i === 3 ? brass : basalt,
    0,
    0.08 + i * 0.19,
    0,
  );
}
const dial = place(new T.TorusGeometry(1.85, 0.09, 12, 128), brass, 0, 2.95, 0);
place(new T.TorusGeometry(1.72, 0.039, 8, 128), ember, 0, 2.95, 0.08);
place(new T.TorusGeometry(2.04, 0.018, 8, 128), brass, 0, 2.95, -0.06);
for (let i = 0; i < 72; i++) {
  const a = (i * Math.PI) / 36;
  const mark = slab(
    i % 6 ? brass : ember,
    Math.sin(a) * 2.18,
    2.95 + Math.cos(a) * 2.18,
    0,
    0.032,
    i % 6 ? 0.105 : 0.33,
    0.07,
  );
  mark.rotation.z = -a;
}
const ore = place(new T.IcosahedronGeometry(1.05, 0), basalt, 0, 2.95, 0.12);
ore.scale.y = 1.25;
const orbit = place(new T.TorusGeometry(1.4, 0.025, 8, 96), ice, 0, 2.95, 0.13);
orbit.rotation.x = 1.25;
const shard = new T.OctahedronGeometry(0.06);
for (let i = 0; i < 100; i++) {
  const a = i * 2.39996;
  const m = place(
    shard,
    i % 4 ? brass : ember,
    Math.sin(a) * (2.3 + (i % 13) * 0.14),
    1 + i * 0.041,
    Math.cos(a) * 2.1,
  );
  m.scale.setScalar(0.16 + 0.085 * (i % 6));
}
const composer = new EffectComposer(renderer);
const world = new RenderPass(scene, camera);
const mirror = new PlanarReflection({ width: 7, depth: 28, scale: 0.65 });
world.planarReflection = mirror;
const haze = new VolumetricFog(sun, {
  density: 0.025,
  heightFalloff: 0.17,
  anisotropy: 0.61,
  steps: 40,
  ambient: new T.Vector3(0.031, 0.068, 0.12),
  maxDistance: 42,
  shadowSize: 768,
});
const aa = new TemporalAAPass();
const blur = new MotionBlurPass({ shutter: 0.28 });
const meter = new AutoExposurePass({ key: 0.088, min: 0.48, max: 1.15 });
const bloom = new UnrealBloomPass(new T.Vector2(), 0.255, 0.28, 1.05);
const film = new FilmPass({
  vignette: 0.57,
  contrast: 1.13,
  saturation: 1.09,
  shadows: new T.Vector3(0.8, 0.96, 1.12),
  grain: 0.004,
});
for (const p of [world, haze, aa, blur, meter, bloom, film, new OutputPass()]) composer.addPass(p);
const adaptive = new DynamicResolution({ minScale: 0.6, budgetMs: 20 });
function quality(enabled: boolean) {
  for (const p of [mirror, haze, aa, blur, meter, bloom, film]) p.enabled = enabled;
  T.setShadowFilter(sun, enabled ? 'pcss' : 'pcf');
  composer.resetHistory();
}
quality(true);
function resize() {
  const w = Math.max(1, innerWidth),
    h = Math.max(1, innerHeight);
  renderer.setPixelRatio(Math.min(1, 1280 / w, 800 / h));
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
resize();
addEventListener('resize', resize);
let paused = false;
addEventListener('pointerdown', () => quality(!film.enabled));
addEventListener('keydown', (event) => {
  if (event.repeat) return;
  if (event.code === 'Space') quality(!film.enabled);
  if (event.code === 'KeyP') paused = !paused;
  if (event.code === 'KeyR')
    composer.dynamicResolution = composer.dynamicResolution ? null : adaptive;
});
let last: number | undefined,
  time = 6;
renderer.setAnimationLoop((now) => {
  const dt = last === undefined ? 1 / 60 : Math.max(0, (now - last) * 0.001);
  last = now;
  if (!paused) time += Math.min(dt, 0.05);
  phase.value = time * 1.8;
  ore.rotation.set(0.33, time * 0.4, 0.12);
  orbit.rotation.z = time * 0.16;
  orbit.rotation.y = 0.4 * Math.sin(time * 0.7);
  dial.rotation.y = 0.08 * Math.sin(time);
  camera.position.set(1.48 * Math.sin(time * 0.18), 1.7 + 0.2 * Math.sin(time * 0.3), 10.4);
  camera.lookAt(0, 2.13, 0);
  composer.render(dt);
});
