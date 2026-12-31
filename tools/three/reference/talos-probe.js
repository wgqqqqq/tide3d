// Installed before the game entry only in the WebGPU/Metal capture bundle.
import { pass, RenderPipeline, ssr } from '@tide3d/three/webgpu';

globalThis.__talosMeasure = (ctx) => {
  const { renderer, scene, camera, presets, world, mirror, ao, mist, glow, grade, aa } = ctx;
  const effect = ssr(pass(scene, camera));
  effect.maxDistance.value = 12;
  effect.thickness.value = 0.1;
  effect.blurQuality = 2;
  effect.binaryRefine = true;
  const pipeline = new RenderPipeline(renderer, effect);
  const geometry = { meshes: 0, instances: 0, casters: 0, receivers: 0 };
  scene.traverseVisible((object) => {
    if (!object.isMesh || object === ctx.skyDome) return;
    const count = object.isInstancedMesh ? object.count : 1;
    geometry.meshes++;
    geometry.instances += count;
    if (object.castShadow) geometry.casters += count;
    if (object.receiveShadow) geometry.receivers += count;
  });
  const high = globalThis.__talosHigh;
  const track = globalThis.__talosTrack;
  renderer.setSize(track ? 960 : high ? 2560 : 1280, track ? 600 : high ? 1600 : 800);
  for (let i = 0; i < 144; i++) ctx.step(1 / 60);
  if (track) {
    world.pipeline = pipeline;
    mirror.enabled = mist.enabled = grade.enabled = aa.enabled = false;
    let frame = 0;
    renderer.setAnimationLoop(() => {
      const shot = track[frame];
      ctx.applyPreset(0);
      ctx.step(1 / 60);
      ctx.step(1 / 60);
      camera.position.fromArray(shot.eye);
      camera.lookAt(...shot.target);
      ctx.skyDome.position.copy(camera.position);
      ctx.draw();
      globalThis.__tideReplayProbe = {
        capture: 'metal-' + frame,
        eye: camera.position.toArray(),
        done: ++frame === track.length,
      };
    });
    return;
  }
  const wetness = mirror.wetness;
  const shots = [];
  for (const mode of ['ssr', 'planar']) {
    for (const [index, p] of presets.entries()) shots.push([mode, index, p.name]);
    if (high) continue;
    for (const disabled of [
      'ao',
      'bloom',
      mode,
      'shadow',
      ...(mode === 'planar' ? ['grade', 'aa', 'mist', 'wet'] : []),
    ])
      shots.push([mode, 0, 'no-' + disabled, disabled]);
    shots.push([mode, 0, 'restored']);
  }
  let tick = 0;
  renderer.setAnimationLoop(() => {
    if (!globalThis.__tideHost.native && globalThis.__tideReplayProbe) return;
    const [mode, index, tag, disabled = null] = shots[tick++];
    const planar = mode === 'planar';
    ctx.applyPreset(index);
    world.pipeline = planar ? null : pipeline;
    effect.intensity.value = disabled === 'ssr' ? 0 : 1;
    ctx.sun.castShadow = disabled !== 'shadow';
    ao.enabled = disabled !== 'ao';
    glow.enabled = disabled !== 'bloom';
    mirror.enabled = planar && disabled !== 'planar';
    mist.enabled = planar && disabled !== 'mist';
    mirror.wetness = disabled === 'wet' ? null : wetness;
    grade.enabled = planar && disabled !== 'grade';
    aa.enabled = planar && disabled !== 'aa';
    ctx.draw();
    globalThis.__tideReplayProbe = {
      capture: mode + '-' + tag,
      mode,
      tag,
      disabled,
      eye: camera.position.toArray(),
      target: presets[index].target,
      geometry,
      fov: camera.fov,
      near: camera.near,
      far: camera.far,
      shadowSize: ctx.sun.shadow.mapSize.toArray(),
      exposure: renderer.toneMappingExposure,
      ao: [ao.radius, ao.scale, ao.thickness],
      bloom: [glow.strength, glow.radius, glow.threshold],
      ssr: [
        effect.quality.value,
        effect.maxDistance.value,
        effect.thickness.value,
        effect.blurQuality,
        effect.binaryRefine,
      ],
      done: tick === shots.length,
    };
  });
};
