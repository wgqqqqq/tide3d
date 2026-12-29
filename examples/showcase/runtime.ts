/// <reference path="./assets.d.ts" />
import * as T from '@tide3d/three';
import { PlanarReflection } from '@tide3d/engine';
import night from './night.bin';
import forest from './forest.bin';
import studio from './studio.bin';

const probes = { night, forest, studio };
export type Setting = keyof typeof probes;
type Update = (dt: number, keys: ReadonlySet<string>) => void;

const mirrors = new WeakMap<T.Scene, PlanarReflection>();
export function wetMirror(
  scene: T.Scene,
  y: number,
  width: number,
  depth: number,
  x: number,
  z: number,
  opacity: number,
) {
  if (mirrors.has(scene)) throw Error('Use one mirror per scene');
  const mirror = new PlanarReflection({ width, depth, center: [x, y, z], strength: opacity });
  mirrors.set(scene, mirror);
  return mirror;
}

export function showcase(
  setting: Setting,
  build: (scene: T.Scene, camera: T.PerspectiveCamera) => Update,
) {
  const host = (globalThis as { __tideHost?: { game?: boolean } }).__tideHost;
  if (host) host.game = true;
  const renderer = new T.WebGLRenderer({ antialias: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(52, 1.6, 0.1, 500);
  const src = probes[setting];
  const env = new T.DataTexture(
    new Uint16Array(src.buffer, src.byteOffset, src.byteLength / 2),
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
  scene.environmentIntensity = setting === 'night' ? 0.22 : 0.75;
  const update = build(scene, camera);
  const mirror = mirrors.get(scene);
  const intensity = scene.environmentIntensity;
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
      if (e.code === 'KeyM' && mirror) mirror.enabled = !mirror.enabled;
      if (e.code === 'KeyI')
        scene.environmentIntensity = scene.environmentIntensity ? 0 : intensity;
      if (e.code === 'KeyH') renderer.shadowMap.enabled = !renderer.shadowMap.enabled;
    }
    keys.add(e.code);
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());
  let last = 0,
    acc = 0;
  function draw() {
    if (mirror) mirror.render(renderer, scene, camera);
    else renderer.render(scene, camera);
  }
  renderer.setAnimationLoop((ms: number) => {
    acc += last ? Math.min(0.1, (ms - last) * 0.001) : 1 / 60;
    last = ms;
    while (acc >= 1 / 60) {
      update(1 / 60, keys);
      acc -= 1 / 60;
    }
    draw();
  });
}
