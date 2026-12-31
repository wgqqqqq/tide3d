/// <reference path="../showcase/assets.d.ts" />
import * as T from '@tide3d/three';
import { ColorGrade, PlanarReflection } from '@tide3d/engine';
import {
  EffectComposer,
  FXAAPass,
  GTAOPass,
  OutputPass,
  RenderPass,
  UnrealBloomPass,
  VolumetricFog,
} from '@tide3d/engine/composer';
import studio from '../showcase/studio.bin';
import { createPalette } from './materials';
import { bakeStaticGroup } from './batch';
import { createSky } from './sky';
import { buildProtocolCore } from './core';
import { buildIndustry } from './industry';
import { buildDetail } from './detail';
import { buildMeadow } from './vegetation';
import { buildTerrain } from './terrain';

interface CameraPreset {
  name: string;
  eye: [number, number, number];
  target: [number, number, number];
}

// Four curated Endfield-inspired cinematic camera views.
const PRESETS: CameraPreset[] = [
  // 1 · Hero key-art composition: low perspective so the wet concrete
  // apron reflects the entire Protocol Core, cyan rings, and Originium spires
  // while framing the full tower, sky beam, ringed planet & distant gantries.
  { name: 'hero', eye: [-10.6, 2.7, 30.4], target: [-0.15, 7.25, -2.2] },
  // 2 · Intimate PBR close-up of the glowing Originium crystal cluster,
  // clearcoat obsidian facets, wet apron reflection & Protocol Core base.
  { name: 'crystal', eye: [-1.4, 2.55, 11.2], target: [-6.8, 2.15, 3.2] },
  // 3 · Elevated tactical overview showing the octagonal landing pad,
  // power grid catenaries, refineries, conveyor bridge & patrol drones.
  { name: 'aerial', eye: [21.5, 15.8, 20.5], target: [-0.8, 3.6, -1.8] },
  // 4 · Dramatic upward close-up of the Protocol Core gyroscopic rings,
  // cyan reactor beam & industrial gantry against the ringed planet sky.
  { name: 'core', eye: [-8.4, 3.4, 9.6], target: [-0.8, 9.4, -2.6] },
];

const host = (globalThis as { __tideHost?: { game?: boolean } }).__tideHost;
if (host) host.game = true;

const renderer = new T.WebGLRenderer({ antialias: true });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFShadowMap;
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.96;

const scene = new T.Scene();
scene.fog = new T.FogExp2(0x90abc6, 0.007);

const camera = new T.PerspectiveCamera(48, 1.6, 0.2, 520);

// CC0 HDR equirectangular probe for physically grounded metallic reflections.
const env = new T.DataTexture(
  new Uint16Array(studio.buffer, studio.byteOffset, studio.byteLength / 2),
  256,
  128,
  T.RGBAFormat,
  T.HalfFloatType,
);
env.mapping = T.EquirectangularReflectionMapping;
env.colorSpace = T.LinearSRGBColorSpace;
env.flipY = true;
env.minFilter = env.magFilter = T.LinearFilter;
env.needsUpdate = true;
scene.environment = env;
const envBaseIntensity = 0.13;
scene.environmentIntensity = envBaseIntensity;

// Raking twilight sunlight casting crisp 2048x2048 PCF architectural shadows.
const sun = new T.DirectionalLight(0xffebcb, 4.1);
sun.position.set(-26, 31, -1);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.near = 2;
sun.shadow.camera.far = 96;
sun.shadow.camera.left = -24;
sun.shadow.camera.right = 24;
sun.shadow.camera.top = 24;
sun.shadow.camera.bottom = -24;
sun.shadow.bias = -0.0005;
scene.add(sun);

// Cool Talos highland ambient hemisphere fill.
scene.add(new T.HemisphereLight(0xc4d7f5, 0x434858, 0.94));

// Local tactical lighting: cyan Protocol Core glow + warm Originium cluster glow.
const coreLight = new T.PointLight(0x28dcff, 46, 26, 1.8);
coreLight.position.set(-1.5, 7.8, -2.0);
scene.add(coreLight);

const leftOriginiumLight = new T.PointLight(0xff7e20, 32, 18, 1.9);
leftOriginiumLight.position.set(-7.6, 2.6, 4.6);
scene.add(leftOriginiumLight);

const rightOriginiumLight = new T.PointLight(0xff7e20, 30, 18, 1.9);
rightOriginiumLight.position.set(14.0, 2.8, 1.8);
scene.add(rightOriginiumLight);

const palette = createPalette();
const skyClock = { value: 0 };
const skyDome = createSky(scene, skyClock);
const staticStage = new T.Group();
const coreAnim = buildProtocolCore(scene, staticStage, palette);
const industryAnim = buildIndustry(scene, staticStage, palette);
const terrainAnim = buildTerrain(scene, staticStage, palette);
buildDetail(staticStage, palette);
buildMeadow(scene);
bakeStaticGroup(staticStage, scene);

// Real-time planar wet-concrete reflection across the 38m x 38m industrial apron.
// The optional WebGL 2 control only supports the shared color passes.
const hasSurface = renderer.isTideRenderer === true;
const mirrorStrength = hasSurface ? 0.76 : 0.23;
const mirror = new PlanarReflection({
  width: 38,
  depth: 38,
  center: [0, 0.02, 0],
  strength: mirrorStrength,
  wetness: hasSurface ? 0.72 : null,
  distortion: 0.055,
  roughness: 0.13,
});

// Keep the reflected highlights in linear light through the lens effects.
const composer = new EffectComposer(renderer);
const ao = new GTAOPass(scene, camera, { radius: 1.2, scale: 1, thickness: 1 });
const mist = new VolumetricFog(sun, {
  density: 0.003,
  heightFalloff: 0.14,
  anisotropy: 0.48,
  steps: 24,
});
const glow = new UnrealBloomPass(undefined, 0.18, 0.45, 1.1);
const grade = new ColorGrade({ saturation: 0.91, vignette: 0.3 });
const world = new RenderPass(scene, camera);
composer.addPass(world);
composer.addPass(mirror);
ao.enabled = mist.enabled = hasSurface;
composer.addPass(ao);
composer.addPass(mist);
composer.addPass(glow);
composer.addPass(grade);
composer.addPass(new OutputPass());
const aa = new FXAAPass();
composer.addPass(aa);

// Interactive & scripted camera state.
let simTime = 0;
let presetIndex = 0;
let orbitMode = true;
let orbitAngle = 0;
let freeCam = false;
const target = new T.Vector3();
const forward = new T.Vector3();
const right = new T.Vector3();
const up = new T.Vector3(0, 1, 0);

function applyPreset(index: number) {
  presetIndex = ((index % PRESETS.length) + PRESETS.length) % PRESETS.length;
  const preset = PRESETS[presetIndex];
  camera.position.set(...preset.eye);
  target.set(...preset.target);
  camera.lookAt(target);
  freeCam = false;
  orbitAngle = 0;
}
applyPreset(0);

const keys = new Set<string>();
const resize = () => {
  const w = Math.max(1, Math.min(innerWidth, Math.floor(innerHeight * 1.6)));
  renderer.setSize(w, Math.round(w / 1.6));
};
resize();
document.body.appendChild(renderer.domElement);
addEventListener('resize', resize);
addEventListener('keydown', (e) => {
  if (!e.repeat) {
    if (e.code === 'Digit1') {
      orbitMode = false;
      applyPreset(0);
    } else if (e.code === 'Digit2') {
      orbitMode = false;
      applyPreset(1);
    } else if (e.code === 'Digit3') {
      orbitMode = false;
      applyPreset(2);
    } else if (e.code === 'Digit4') {
      orbitMode = false;
      applyPreset(3);
    } else if (e.code === 'Space') {
      orbitMode = !orbitMode;
    } else if (e.code === 'KeyM') {
      mirror.enabled = !mirror.enabled;
    } else if (e.code === 'KeyB') {
      glow.enabled = !glow.enabled;
    } else if (e.code === 'KeyG') {
      grade.enabled = !grade.enabled;
    } else if (e.code === 'KeyF' && hasSurface) {
      mist.enabled = !mist.enabled;
    } else if (e.code === 'KeyO' && hasSurface) {
      ao.enabled = !ao.enabled;
    } else if (e.code === 'KeyI') {
      scene.environmentIntensity = scene.environmentIntensity ? 0 : envBaseIntensity;
    } else if (e.code === 'KeyH') {
      renderer.shadowMap.enabled = !renderer.shadowMap.enabled;
    } else if (e.code === 'KeyR') {
      orbitMode = true;
      applyPreset(0);
    }
  }
  keys.add(e.code);
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

function step(dt: number) {
  simTime += dt;
  skyClock.value = simTime;
  coreAnim.update(simTime);
  industryAnim.update(simTime);
  terrainAnim.update(simTime);

  // Subtle reactor & Originium light breathing.
  coreLight.intensity = 44 + Math.sin(simTime * 2.6) * 6;
  leftOriginiumLight.intensity = 30 + Math.sin(simTime * 3.1 + 0.7) * 4;
  rightOriginiumLight.intensity = 28 + Math.cos(simTime * 2.8) * 4;

  // Free camera movement on WASD / arrows.
  const moveZ = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
  const moveX = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
  const moveY = (keys.has('KeyE') ? 1 : 0) - (keys.has('KeyQ') ? 1 : 0);
  const turn = (keys.has('ArrowLeft') ? 1 : 0) - (keys.has('ArrowRight') ? 1 : 0);
  if (moveZ || moveX || moveY || turn) {
    freeCam = true;
    orbitMode = false;
    const speed = (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 14 : 6.5) * dt;
    camera.getWorldDirection(forward);
    if (turn) {
      forward.applyAxisAngle(up, turn * 1.15 * dt);
    }
    right.crossVectors(forward, up).normalize();
    camera.position.addScaledVector(forward, moveZ * speed);
    camera.position.addScaledVector(right, moveX * speed);
    camera.position.y = Math.max(0.6, camera.position.y + moveY * speed);
    target.copy(camera.position).addScaledVector(forward, 10);
    camera.lookAt(target);
  } else if (orbitMode && !freeCam) {
    // Gentle cinematic breathing/dolly around the active preset.
    orbitAngle += dt * 0.12;
    const base = PRESETS[presetIndex];
    const dx = base.eye[0] - base.target[0];
    const dz = base.eye[2] - base.target[2];
    const swing = Math.sin(orbitAngle) * 0.24;
    const c = Math.cos(swing);
    const s = Math.sin(swing);
    camera.position.set(
      base.target[0] + dx * c - dz * s,
      base.eye[1] + Math.sin(orbitAngle * 1.5) * 0.25,
      base.target[2] + dx * s + dz * c,
    );
    target.set(...base.target);
    camera.lookAt(target);
  }

  skyDome.position.copy(camera.position);
}

function draw() {
  composer.render();
}

// Optional deterministic hook consumed only by the three-way comparison suite.
const probeHook = (globalThis as { __talosMeasure?: (ctx: Record<string, unknown>) => void })
  .__talosMeasure;

if (probeHook) {
  probeHook({
    renderer,
    scene,
    camera,
    mirror,
    world,
    ao,
    mist,
    aa,
    glow,
    grade,
    sun,
    skyDome,
    presets: PRESETS,
    envBaseIntensity,
    mirrorStrength,
    applyPreset(index: number) {
      orbitMode = false;
      applyPreset(index);
      skyDome.position.copy(camera.position);
    },
    setOrbit(enabled: boolean) {
      orbitMode = enabled;
    },
    step,
    draw,
  });
} else {
  let last = 0;
  let acc = 0;
  step(0);
  renderer.setAnimationLoop((ms: number) => {
    acc += last ? Math.min(0.1, (ms - last) * 0.001) : 1 / 60;
    last = ms;
    while (acc >= 1 / 60) {
      step(1 / 60);
      acc -= 1 / 60;
    }
    draw();
  });
}
