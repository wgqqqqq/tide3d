/// <reference path="../showcase/assets.d.ts" />
import * as T from '@tide3d/three';
import { PlanarReflection } from '@tide3d/engine';
import {
  EffectComposer,
  FXAAPass,
  FilmPass,
  OutputPass,
  RenderPass,
  UnrealBloomPass,
} from '@tide3d/engine/composer';
import { studioLight } from '../harbor-kit/lighting';
import { sportsCar } from '../harbor-kit/sport';
import { spray } from '../harbor-kit/surfaces';
import { Drive, clamp, smooth, finish, gates } from './drive';
import { atmosphere } from '../harbor-kit/sky';
import { port } from './port';
import { vehicle, palette } from '../harbor-kit/fleet';

const host = globalThis as {
  __tideHost?: { game?: boolean };
  tideView?: (state: Drive, finish: number, g: typeof gates, quality: boolean) => void;
};
if (host.__tideHost) host.__tideHost.game = true;
const state = new Drive();
const renderer = new T.WebGLRenderer({ antialias: true });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFShadowMap;
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.69;
document.body.appendChild(renderer.domElement);
const scene = new T.Scene();
const mist = new T.FogExp2(0xd2986b, 0.0059);
scene.fog = mist;
const gold = new T.Color(0xe09965),
  blue = new T.Color(0x334866);
const camera = new T.PerspectiveCamera(48, 1.6, 0.1, 1100);
const sky = atmosphere(scene);
scene.environment = studioLight();
scene.environmentIntensity = 0.086;
const sun = new T.DirectionalLight(0xffbe77, 2.14);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -34, right: 34, top: 23, bottom: -23, near: 1, far: 175 });
sun.shadow.camera.updateProjectionMatrix();
sun.shadow.bias = -0.00036;
sun.shadow.normalBias = 0.018;
const rim = new T.PointLight(0xd8ebff, 2.4, 5);
const back = new T.PointLight(0xff2907, 3.6, 3.2);
scene.add(sun, sun.target, new T.HemisphereLight(0xc1daeb, 0x677277, 0.8), rim, back);
port(scene);
const traffic = state.traffic.map((c, i) =>
  vehicle(c.truck ? 'truck' : 'sedan', palette[i % palette.length]),
);
scene.add(...traffic.map((c) => c.root));
const car = sportsCar();
scene.add(car.root);
const wake = spray(scene);
const colors = [0xf04317, 0x00bbbb, 0xe1ded1, 0x334082];
let color = 0;
const composer = new EffectComposer(renderer);
const mirror = new PlanarReflection({
  width: 17.85,
  depth: 748,
  center: [0, 0.016, -344],
  strength: 0.64,
  scale: 0.8,
  wetness: 0.78,
  distortion: 0.072,
  roughness: 0.12,
});
const bloom = new UnrealBloomPass(undefined, 0.049, 0.28, 1.55);
const grade = new FilmPass({
  saturation: 1.05,
  exposure: 0.91,
  acesMix: 0.74,
  contrast: 1.012,
  shadows: new T.Vector3(0.79, 1.0, 1.063),
  highlights: new T.Vector3(1.05, 1, 0.91),
  vignette: 0.72,
  grain: 0.005,
  streak: 0,
  sharpen: 0.13,
});
for (const p of [
  new RenderPass(scene, camera),
  mirror,
  bloom,
  grade,
  new OutputPass(),
  new FXAAPass(),
])
  composer.addPass(p);
let quality = true;
function resize() {
  const w = Math.max(1, innerWidth),
    h = Math.max(1, innerHeight);
  renderer.setPixelRatio(Math.min(1, (quality ? 1680 : 1056) / w, (quality ? 970 : 638) / h));
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
resize();
addEventListener('resize', resize);
const keys = new Set<string>();
let recoverTap = false;
addEventListener('keydown', (e) => {
  if (e.repeat) return;
  keys.add(e.code);
  if (state.mode === 'run' && state.blocked && (e.code === 'ArrowLeft' || e.code === 'KeyA'))
    recoverTap = true;
  if (e.code === 'KeyR') state.start();
  if (e.code === 'KeyM') Object.assign(state, new Drive());
  if (e.code === 'KeyB') state.start(true);
  if (
    [
      'Space',
      'KeyW',
      'KeyA',
      'KeyS',
      'KeyD',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
    ].includes(e.code)
  )
    state.demo = false;
  if (e.code === 'KeyC') state.chase = !state.chase;
  if (e.code === 'KeyV') car.paint.color.setHex(colors[++color % colors.length]);
  if (e.code === 'KeyP' || e.code === 'Escape') state.pause();
  if (e.code === 'Enter')
    state.mode === 'paused' ? state.pause() : state.mode !== 'run' && state.start();
  if (state.mode === 'title' && (e.code === 'KeyW' || e.code === 'ArrowUp')) state.start();
  if (e.code === 'KeyQ') {
    quality = !quality;
    mirror.enabled = bloom.enabled = renderer.shadowMap.enabled = quality;
    resize();
  }
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => {
  keys.clear();
  recoverTap = false;
  if (state.mode === 'run') state.pause();
});
let clock = 0,
  last = -1,
  acc = 0;
function draw(dt: number) {
  const { x, d, t, steer, speed } = state;
  for (let i = 0; i < traffic.length; i++) {
    const c = state.traffic[i],
      body = traffic[i].root;
    body.visible = c.d > d - 12 && c.d < d + 213 && c.d < 698;
    body.position.set(c.x, 0, -c.d);
    body.rotation.y = -c.yaw;
    if (body.visible) traffic[i].update(c.d, c.v < 9.7, c.yaw);
  }
  wake(x, d, speed, state.yaw, quality);
  car.root.position.set(x, 0, -d);
  const axis = state.yaw / 0.12;
  car.root.rotation.y = -state.yaw;
  car.update(
    d,
    state.braking || state.blocked,
    steer * 0.3,
    axis * 0.02,
    (state.braking ? 0.014 : 0) * smooth(speed / 8) + Math.sin(state.hit * 16) * state.hit * 0.023,
  );
  rim.position.set(x - 2.55, 2.55, -d + 1.4);
  back.position.set(x, 0.48, -d + 2.55);
  const dusk = smooth((d - 306) / 131);
  rim.intensity = 3.1 + dusk * (5 + 5 * Math.cos(d * 0.35));
  rim.color.setHex(d > 400 && Math.floor((d - 400) / 18) % 3 === 0 ? 0xff709c : 0xb0eaff);
  mist.color.copy(gold).lerp(blue, dusk);
  mist.density = 0.0059 + dusk * 0.0016;
  sun.intensity = 2.14 - 2.03 * dusk;
  sun.position.set(x + 16, 21, -d - 96);
  back.intensity = state.braking || state.blocked ? 6.3 : 1.9;

  sun.target.position.set(x, 0, -d - 12);
  const hero = state.mode === 'title',
    k = hero ? 0 : smooth(t / 1.26);
  const portrait = clamp((1.26 - camera.aspect) / 0.8);
  const orbit = -3.49 + Math.sin(clock * 0.22) * 0.51;
  const tremor = Math.max(0, state.hit - 0.32) * Math.sin(t * 64) * 0.27;
  const fly = state.demo && state.chase ? smooth((d - 182) / 66) * (1 - smooth((d - 268) / 55)) : 0;
  // Rise over the bonnet of a close follower before it can enter the camera frustum.
  let lift = 0;
  if (state.chase)
    for (const c of state.traffic) {
      const behind = d - c.d;
      const lateral = 1 - smooth((Math.abs(c.x - x) - 1.55) / 1.2);
      const near = smooth((behind - 2.3) / 2.55) * (1 - smooth((behind - 6.7) / 5.4));
      lift = Math.max(lift, lateral * near * (c.truck ? 1 : 0.44));
    }
  lift *= 1 - fly;
  const follow = (state.chase ? 7.13 : -0.18) + fly * 7.2 - lift * 1.3;
  camera.position.set(
    x + orbit * (1 - k) - 0.48 * axis * k,
    1.18 + (state.chase ? 1.41 : 0.23) * k + tremor + fly * 7.8 + 3.27 * lift,
    -d + 6.92 + (follow - 6.92) * k + portrait * (1 - k) * 0.76,
  );
  camera.fov = 39 + 11 * lift + (10 + speed * 0.26) * k + Math.max(0, 1.45 - camera.aspect) * 32;
  camera.lookAt(
    x - (1.42 - 1.85 * portrait) * (1 - k) + axis * 0.65 * k,
    1.12 - 0.49 * k + 1.91 * portrait * (1 - k),
    -d - 0.7 - 7 * k - 7 * fly + 5.8 * lift,
  );
  camera.updateProjectionMatrix();
  sky(camera.position, clock, dusk);
  composer.render(dt);
  host.tideView?.(state, finish, gates, quality);
}
renderer.setAnimationLoop((now) => {
  const dt = last < 0 ? 1 / 60 : clamp((now - last) * 0.001, 0, 0.15);
  last = now;
  acc += dt;
  while (acc >= 1 / 60) {
    if (state.mode === 'title' || state.mode === 'run') clock += 1 / 60;
    state.step(
      keys.has('KeyW') || keys.has('ArrowUp'),
      keys.has('KeyS') || keys.has('ArrowDown') || keys.has('Space'),
      Number(keys.has('KeyD') || keys.has('ArrowRight')) -
        Number(recoverTap || keys.has('KeyA') || keys.has('ArrowLeft')),
    );
    recoverTap = false;
    acc -= 1 / 60;
  }
  draw(dt);
});
