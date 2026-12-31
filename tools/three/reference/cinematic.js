import { PlanarReflection } from '@tide3d/engine';
import * as T from '@tide3d/three/webgpu';
import {
  DynamicResolution,
  EffectComposer,
  RenderPass,
  VolumetricFog,
  TemporalAAPass,
  MotionBlurPass,
  FilmPass,
  ReflectionProbe,
  LocalProbePass,
  ShaderPass,
  AutoExposurePass,
  OutputPass,
  CameraLayerPass,
} from '@tide3d/engine/composer';
import { makeHdrScene } from './hdr-scene.mjs';
const { renderer, scene, camera } = makeHdrScene(T);
const light = new T.DirectionalLight(0xffe0bc, 3);
light.position.set(3, 5, -2);
light.castShadow = true;
light.shadow.radius = 12;
renderer.shadowMap.enabled = true;
T.setShadowFilter(light, 'pcss');
scene.add(light, light.target);
const box = scene.children.find((o) => o.geometry?.type === 'BoxGeometry');
box.material = new T.MeshStandardNodeMaterial({
  positionNode: T.positionLocal.add(T.vec3(0.05, 0.02, 0)),
  color: 0x465ea0,
  worldNormalNode: T.vec3(0.2, 0.8, 0.4),
  emissiveNode: T.vec3(0.1, 0, 0),
  directGainNode: T.vec3(1.2, 1, 0.8),
  indirectGainNode: T.vec3(0.7, 0.6, 0.5),
});
scene.traverse((o) => {
  if (o.isMesh) o.castShadow = o.receiveShadow = true;
});
const floor = scene.children.find((o) => o.material?.metalness === 1);
const wetWeight = T.uniform(1);
floor.material = new T.MeshStandardNodeMaterial({
  color: 0xbecdeb,
  metalness: 1,
  roughness: 0.12,
  planarReflectionNode: wetWeight,
});
const world = new RenderPass(scene, camera);
const ssr = T.ssr(T.pass(scene, camera));
const pipeline = new T.RenderPipeline(renderer, ssr);
const composer = new EffectComposer(renderer);
const views = [];
const render = renderer.render.bind(renderer);
renderer.render = (s, c) => {
  if (s === scene) views.push(renderer.getRenderTarget()?.tideCameraOutput ?? 'color');
  return render(s, c);
};
const fog = new VolumetricFog(light, { density: 0.09, steps: 16 });
const film = new FilmPass({ vignette: 0.2, grain: 0.01, flare: 0.2 });
const auto = new AutoExposurePass();
const aa = new TemporalAAPass(),
  blur = new MotionBlurPass();
const front = new T.Scene(),
  eye = new T.PerspectiveCamera(52, 1.6, 0.01, 10);
const cube = new T.Mesh(
  new T.BoxGeometry(0.2, 0.2, 0.2),
  new T.MeshBasicMaterial({ color: 0xff5500 }),
);
cube.position.set(-0.5, -0.32, -1.2);
front.add(cube);
const layer = new CameraLayerPass(front, eye);
for (const p of [world, fog, aa, blur, layer, auto, film, new OutputPass()]) composer.addPass(p);
const probe = new LocalProbePass(
  [-1, 1].map(
    (x) =>
      new ReflectionProbe({
        size: 64,
        position: new T.Vector3(x, 1, 2),
        halfSize: new T.Vector3(3, 3, 4),
      }),
  ),
);
const wet = new PlanarReflection({ width: 8, depth: 8, wetness: 0.7, center: [0, 0.02, 0] });
const hardware = new T.WebGLRenderTarget(320, 200, { depthTexture: new T.DepthTexture(320, 200) });
const inspect = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, zMap: { value: null } },
  fragmentShader: `uniform sampler2D tDiffuse,zMap;varying vec2 vUv;
 void main(){float d=texture2D(zMap,vUv).r;gl_FragColor=vec4(vec3(clamp((1.-d)*35.,0.,1.)),1.);}`,
});
inspect.uniforms.zMap.value = hardware.depthTexture;
for (const pass of [wet, probe, inspect]) composer.insertPass(pass, 1);
// A checkerboard must converge to grey in the coarsest mip. Three
// independent constant channels test simultaneous writes to all four slots.
const multi = new T.WebGLRenderTarget(64, 64, {
  type: T.HalfFloatType,
  count: 4,
  depthBuffer: false,
});
multi.texture.generateMipmaps = true;
multi.texture.minFilter = T.LinearMipmapLinearFilter;
const pattern = new ShaderPass({
  uniforms: { tDiffuse: { value: null } },
  fragmentShader: `void main(){
  gl_FragData[0]=vec4(mod(floor(gl_FragCoord.x)+floor(gl_FragCoord.y),2.));
  gl_FragData[1]=vec4(.125);
  gl_FragData[2]=vec4(.25);
  gl_FragData[3]=vec4(.375);
 }`,
});
const levels = new ShaderPass({
  uniforms: {
    tDiffuse: { value: null },
    a: { value: null },
    b: { value: null },
    c: { value: null },
    d: { value: null },
  },
  fragmentShader: `uniform sampler2D a,b,c,d;varying vec2 vUv;
 void main(){
 float x=textureLod(a,vUv,6.).r;
 float y=texture2D(b,vUv).r+texture2D(c,vUv).r+texture2D(d,vUv).r;
 gl_FragColor=vec4(float(abs(x-.5)<.001),float(abs(y-.75)<.001),0.,1.);
 }`,
});
['a', 'b', 'c', 'd'].forEach((name, i) => (levels.uniforms[name].value = multi.textures[i]));
composer.insertPass(levels, 1);
const lut = new T.DataTexture(
  new Uint8Array(32).map((_, i) => (i % 4 === 0 || i % 4 === 3 ? 255 : 0)),
  4,
  2,
);
lut.needsUpdate = true;
const shots = [
  'base',
  'shadow',
  'fog',
  'unshadowed',
  'film',
  'auto',
  'layer',
  'full',
  'move',
  'reset',
  'restored',
  'wet',
  'dryMask',
  'probe',
  'depth',
  'material',
  'dry',
  'velocity0',
  'velocity1',
  'still',
  'taa0',
  'taa1',
  'mips',
  'lut',
  'agx',
  'aces',
  'streak',
  'dirt',
  'sharpen',
  'combined',
  'combinedMove',
  'resized',
];
let tick = 0;
renderer.setAnimationLoop(() => {
  if (!globalThis.__tideHost.native && globalThis.__tideReplayProbe) return;
  // A live simulator keeps drawing the final test state after the sequence.
  if (tick === shots.length) {
    views.length = 0;
    composer.render(1 / 60);
    return;
  }
  const capture = shots[tick++];
  views.length = 0;
  const index = tick - 1;
  const combined = capture.startsWith('combined');
  world.pipeline = combined ? pipeline : null;
  world.planarReflection = combined || ['material', 'dry'].includes(capture) ? wet : null;
  wetWeight.value = capture === 'dry' ? 0 : 1;
  T.setShadowFilter(light, index === 0 || index >= 10 ? 'pcf' : 'pcss');
  fog.enabled = index >= 2 && index < 10;
  fog.shadows = capture !== 'unshadowed';
  film.enabled = index >= 4 && index < 10;
  auto.enabled = index >= 5 && index < 10;
  layer.enabled = index >= 6 && index < 10;
  blur.enabled = aa.enabled = index >= 7 && index < 10;
  if (capture === 'move') box.position.x -= 1;
  if (capture === 'reset') composer.resetHistory();
  if (capture === 'restored') box.position.x += 1;
  wet.enabled = capture === 'wet' || capture === 'dryMask' || !!world.planarReflection;
  wet.wetness = capture === 'dryMask' ? 0 : 0.7;
  if (world.planarReflection) composer.removePass(wet);
  if (capture.startsWith('velocity') || capture === 'still') {
    blur.enabled = true;
    if (capture === 'velocity1') camera.position.x += 0.3;
  }
  if (capture.startsWith('taa')) aa.enabled = true;
  probe.enabled = capture === 'probe';
  inspect.enabled = capture === 'depth';
  if (inspect.enabled) {
    renderer.setRenderTarget(hardware);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
  }
  levels.enabled = capture === 'mips';
  renderer.toneMapping = levels.enabled ? T.NoToneMapping : T.ACESFilmicToneMapping;
  if (levels.enabled) {
    renderer.setRenderTarget(multi);
    renderer.render(pattern.scene, eye);
    renderer.setRenderTarget(null);
  }
  film.lut = capture === 'lut' ? lut : null;
  if (film.lut) {
    film.enabled = true;
    film.grain = film.vignette = 0;
  }
  film.acesMix = capture === 'aces' ? 1 : 0;
  film.streak = capture === 'streak' ? 1 : 0;
  film.dirtMap = capture === 'dirt' ? lut : null;
  film.sharpen = capture === 'sharpen' ? 2 : 0;
  if (['agx', 'aces', 'streak', 'dirt', 'sharpen'].includes(capture)) film.enabled = true;
  if (combined) {
    aa.enabled =
      blur.enabled =
      probe.enabled =
      fog.enabled =
      auto.enabled =
      film.enabled =
      layer.enabled =
        true;
    if (capture === 'combinedMove') {
      cube.position.y += 0.2;
      box.position.x -= 0.6;
    }
  }
  if (capture === 'resized') {
    composer.dynamicResolution = new DynamicResolution({
      window: 1,
      maxScale: 0.65,
      minScale: 0.5,
    });
    fog.enabled = true;
    aa.enabled = true;
  }
  composer.render(capture === 'resized' ? 0.06 : 1 / 60);
  if (capture === 'resized' && composer.readBuffer.width !== 320)
    throw Error('Unexpected resolution');
  globalThis.__tideReplayProbe = {
    capture,
    views: views.slice(),
    adapter: renderer.info.tide.adapter,
    done: tick === shots.length,
  };
});
