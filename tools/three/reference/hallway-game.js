import * as T from '@tide3d/three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  EffectComposer,
  RenderPass,
  GTAOPass,
  UnrealBloomPass,
  OutputPass,
} from '@tide3d/engine/composer';
import { settings, shots, makeHallway, moveCamera } from './hallway-scene.mjs';
import model from 'hallway.glb';
import studio from '../../../examples/showcase/studio.bin';

makeHallway(T, GLTFLoader, model.buffer, studio.buffer).then(
  ({ renderer, scene, camera, materials, prepare }) => {
    const composer = new EffectComposer(renderer);
    const world = new RenderPass(scene, camera);
    const reflection = T.ssr(T.pass(scene, camera));
    world.pipeline = new T.RenderPipeline(renderer, reflection);
    const ao = new GTAOPass(scene, camera, settings.ao);
    const { strength, radius, threshold } = settings.bloom;
    const bloom = new UnrealBloomPass(undefined, strength, radius, threshold);
    for (const pass of [world, ao, bloom, new OutputPass()]) composer.addPass(pass);
    if (globalThis.__hallwayPhase !== undefined) {
      prepare('full', reflection);
      let frame = globalThis.__hallwayPhase;
      const draw = () => {
        moveCamera(camera, frame++);
        composer.render();
      };
      if (globalThis.__tideHost.native) renderer.setAnimationLoop(draw);
      else
        renderer.init().then(() => {
          const backend = globalThis.__hallwayBackend;
          globalThis.__hallwayBench = {
            draw,
            camera,
            materials,
            adapter: backend.adapter(),
            completion: () => backend.completion(),
          };
        });
      return;
    }
    let tick = 0;
    renderer.setAnimationLoop(() => {
      if (!globalThis.__tideHost.native && globalThis.__tideReplayProbe) return;
      const capture = shots[tick++];
      const { view, enableAO, enableBloom } = prepare(capture, reflection);
      ao.enabled = enableAO;
      bloom.enabled = enableBloom;
      composer.render();
      globalThis.__tideReplayProbe = {
        capture,
        materials,
        view,
        adapter: renderer.info.tide.adapter,
        done: tick === shots.length,
      };
    });
  },
);
