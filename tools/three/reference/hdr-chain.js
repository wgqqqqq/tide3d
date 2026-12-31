import * as T from '@tide3d/three/webgpu';
import {
  EffectComposer,
  RenderPass,
  ShaderPass,
  GTAOPass,
  BokehPass,
  UnrealBloomPass,
  OutputPass,
} from '@tide3d/engine/composer';
import { makeHdrScene, gtao } from './hdr-scene.mjs';

const { renderer, scene, camera } = makeHdrScene(T);
const ssr = T.ssr(T.pass(scene, camera));
ssr.maxDistance.value = 6;
ssr.binaryRefine = true;
const pipeline = new T.RenderPipeline(renderer, ssr);
const world = new RenderPass(scene, camera);
// Classify known surfaces using view distance, oct normal and both material
// channels. Always overwrite alpha so subsequent passes must borrow depth.
const probe = new ShaderPass({
  uniforms: {
    tDiffuse: { value: null },
    tViewDepth: { value: null },
    tNormalMaterial: { value: null },
    inspect: { value: 0 },
  },
  fragmentShader: `varying vec2 vUv;
    uniform sampler2D tDiffuse;
    uniform sampler2D tViewDepth;
    uniform sampler2D tNormalMaterial;
    uniform float inspect;
    void main(){
      vec4 m=texture2D(tNormalMaterial,vUv);
      float z=texture2D(tViewDepth,vUv).a;
      bool lamp=distance(m.rg,vec2(.5,.385))<.02 && m.b<.01 && abs(m.a-.72)<.02 && z>5. && z<5.5;
      bool floorHit=distance(m.rg,vec2(.5,.885))<.02 && m.b>.99 && abs(m.a-.12)<.02 && z<50.;
      vec3 labels=vec3(lamp?1.:0.,floorHit?1.:0.,z>65500.?1.:0.);
      gl_FragColor=vec4(mix(texture2D(tDiffuse,vUv).rgb,labels,inspect),1.);
    }`,
});
const ao = new GTAOPass(scene, camera, gtao);
const bokeh = new BokehPass(scene, camera, { focus: 1, aperture: 0.003, maxblur: 0.025 });
const bloom = new UnrealBloomPass(new T.Vector2(), 0.16, 0.35, 1.5);
const composer = new EffectComposer(renderer);
for (const pass of [world, probe, ao, bokeh, bloom, new OutputPass()]) composer.addPass(pass);

const render = renderer.render.bind(renderer);
let views;
renderer.render = (s, c) => {
  if (s === scene) views.push(renderer.getRenderTarget()?.tideCameraOutput ?? 'color');
  return render(s, c);
};
const shots = ['full', 'no-ssr', 'no-bloom', 'sharp', 'no-ao', 'layers', 'ao', 'plain', 'restored'];
let tick = 0;
renderer.setAnimationLoop(() => {
  // Let the browser capture the canvas before advancing to the next case.
  if (!globalThis.__tideHost.native && globalThis.__tideReplayProbe) return;
  const capture = shots[tick++];
  const standalone = capture === 'ao' || capture === 'plain';
  const layers = capture === 'layers';
  world.pipeline = standalone ? null : pipeline;
  ssr.intensity.value = capture === 'no-ssr' ? 0 : 1;
  probe.enabled = !standalone;
  probe.uniforms.inspect.value = +layers;
  ao.enabled = !layers && capture !== 'no-ao' && capture !== 'plain';
  bokeh.enabled = !layers && !standalone && capture !== 'sharp';
  bloom.enabled = !layers && !standalone && capture !== 'no-bloom';
  views = [];
  composer.render();
  globalThis.__tideReplayProbe = {
    capture,
    views,
    adapter: renderer.info.tide.adapter,
    done: tick === shots.length,
  };
});
