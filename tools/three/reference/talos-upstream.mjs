// Run from the repository root with the pinned three.js checkout and Playwright.
// This control uses the game's setup and clock. It never calls the game's draw().
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync as read, writeFileSync as write } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { launch } from '../../compare/browser.mjs';
import { git, revision, sha } from '../official/assets.mjs';
import { frameDiff } from './capture-run.mjs';

const high = process.argv.includes('--high');
const out = resolve(
  process.env.TALOS_UPSTREAM_OUT || (high ? 'target/talos-upstream-high' : 'target/talos-upstream'),
);
const track = process.argv.includes('--motion') ? JSON.parse(read(join(out, 'track.json'))) : null;
const viewport = track
  ? { width: 960, height: 600 }
  : high
    ? { width: 2560, height: 1600 }
    : { width: 1280, height: 800 };
const steps = 144;
const { build } = createRequire(new URL('../native/package.json', import.meta.url))('esbuild');
// Keep three.core.js external so WebGL and WebGPU share object identities.
// The normal game still constructs its own passes, which the probe bypasses.
const { outputFiles } = await build({
  entryPoints: ['examples/talos-anchor/main.ts'],
  bundle: true,
  format: 'esm',
  loader: { '.bin': 'binary' },
  external: ['@tide3d/three'],
  alias: {
    '@tide3d/engine/composer': resolve('packages/engine/composer.js'),
    '@tide3d/engine': resolve('packages/engine/index.js'),
  },
  write: false,
});
const bundle = Buffer.from(outputFiles[0].contents);
const imports = {
  '@tide3d/three': '/build/three.module.js',
  '@tide3d/three/webgpu': '/build/three.webgpu.js',
  '@tide3d/three/tsl': '/build/three.tsl.js',
  'three/webgpu': '/build/three.webgpu.js',
  'three/tsl': '/build/three.tsl.js',
  'three/addons/': '/examples/jsm/',
};
const html = `<!doctype html><style>body{margin:0}canvas{display:block}</style>
  <script type="importmap">${JSON.stringify({ imports })}</script><body>`;

async function setup({ width, height, steps }) {
  const T = await import('three/webgpu');
  const {
    pass,
    mrt,
    normalView,
    metalness,
    roughness,
    screenUV,
    vec2,
    vec4,
    texture,
    rtt,
    builtinIndirectSpecularContext,
    uniform,
    mix,
  } = await import('three/tsl');
  const { ao } = await import('three/addons/tsl/display/GTAONode.js');
  const { depthAwareBlur } = await import('three/addons/tsl/display/depthAwareBlur.js');
  const { ssr } = await import('three/addons/tsl/display/SSRNode.js');
  const { bloom } = await import('three/addons/tsl/display/BloomNode.js');
  let ctx;
  globalThis.__talosMeasure = (state) => (ctx = state);
  await import('/game.js');
  const { renderer: gl, scene, camera, skyDome } = ctx;
  for (let i = 0; i < steps; i++) ctx.step(1 / 60);
  const renderer = new T.WebGPURenderer();
  renderer.setSize(width, height);
  renderer.shadowMap.enabled = gl.shadowMap.enabled;
  renderer.shadowMap.type = gl.shadowMap.type;
  renderer.toneMapping = gl.toneMapping;
  renderer.toneMappingExposure = gl.toneMappingExposure;
  gl.domElement.replaceWith(renderer.domElement);
  await renderer.init();
  if (T.REVISION !== '188' || !renderer.backend.isWebGPUBackend)
    throw Error('Expected r188 WebGPU');

  // WebGPU cannot consume the GLSL ShaderMaterial. Use the original WebGL
  // shader to draw only the sky at each frozen viewpoint in linear FP16.
  const sky = new T.Scene();
  sky.add(skyDome);
  const geometry = { meshes: 0, instances: 0, casters: 0, receivers: 0 };
  scene.traverseVisible((object) => {
    if (!object.isMesh) return;
    const count = object.isInstancedMesh ? object.count : 1;
    geometry.meshes++;
    geometry.instances += count;
    if (object.castShadow) geometry.casters += count;
    if (object.receiveShadow) geometry.receivers += count;
  });
  const back = new T.WebGLRenderTarget(width, height, { type: T.HalfFloatType });
  const data = new Uint16Array(width * height * 4);
  const map = new T.DataTexture(data, width, height, T.RGBAFormat, T.HalfFloatType);
  scene.backgroundNode = texture(map, vec2(screenUV.x, screenUV.y.oneMinus()));
  function setView(index, shot) {
    ctx.applyPreset(index);
    if (shot) {
      ctx.step(1 / 60);
      ctx.step(1 / 60);
      camera.position.fromArray(shot.eye);
      camera.lookAt(...shot.target);
      skyDome.position.copy(camera.position);
    }
    const eye = camera.clone();
    eye.coordinateSystem = T.WebGLCoordinateSystem;
    eye.updateProjectionMatrix();
    gl.setRenderTarget(back);
    gl.render(sky, eye);
    gl.readRenderTargetPixels(back, 0, 0, width, height, data);
    if (!data[3]) throw Error('Missing sky');
    gl.setRenderTarget(null);
    map.needsUpdate = true;
  }

  const pre = pass(scene, camera);
  pre.transparent = false;
  pre.setMRT(mrt({ output: normalView, metal: metalness }));
  const depth = pre.getTextureNode('depth');
  const normal = pre.getTextureNode();
  const occlusion = ao(depth, normal, camera);
  occlusion.radius.value = ctx.ao.radius;
  occlusion.scale.value = ctx.ao.scale;
  occlusion.thickness.value = ctx.ao.thickness;
  const denoise = (input, axis) =>
    rtt(depthAwareBlur(input, depth, axis, camera, 2, occlusion.radius));
  const horizontal = denoise(occlusion.getTextureNode(), vec2(1 / width, 0));
  const visibility = denoise(horizontal, vec2(0, 1 / height));

  // The current frame supplies incident radiance. The second color pass
  // shades screen reflections through the original materials and their BRDF.
  const source = pass(scene, camera).getTextureNode();
  const reflection = ssr(source, depth, normal, {
    camera,
    metalnessNode: pre.getTextureNode('metal').r,
    binaryRefine: true,
  });
  reflection.maxDistance.value = 12;
  const beauty = pass(scene, camera);
  beauty.contextNode = builtinIndirectSpecularContext(
    reflection.getBlurredTextureNode(roughness).sample(screenUV),
  );
  const aoStrength = uniform(1);
  const hdr = vec4(beauty.getTextureNode().rgb.mul(mix(1, visibility.r, aoStrength)), 1);
  const { strength, radius, threshold } = ctx.glow;
  // UnrealBloomPass.js multiplies the weighted sum by 3; BloomNode.js
  // uses the strength directly. Preserve a raw-slider control for this.
  const gain = 3 * strength;
  const glow = bloom(hdr, gain, radius, threshold);
  const pipeline = new T.RenderPipeline(renderer, hdr.add(glow));
  const shadow = ctx.sun.shadow;
  const shadowIntensity = shadow.intensity;
  const reflectionIntensity = reflection.intensity.value;

  globalThis.draw = async ([index, disable, shot]) => {
    setView(index, shot);
    shadow.intensity = disable === 'shadow' ? 0 : shadowIntensity;
    reflection.intensity.value = disable === 'ssr' ? 0 : reflectionIntensity;
    aoStrength.value = disable === 'ao' ? 0 : 1;
    glow.strength.value = disable === 'bloom' ? 0 : disable === 'same-number' ? strength : gain;
    pipeline.render();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { eye: camera.position.toArray(), target: shot?.target ?? ctx.presets[index].target };
  };
  return {
    renderer: 'three.js r188 WebGPU',
    sky: 'three.js r188 WebGL2 FP16',
    geometry,
    camera: { fov: camera.fov, near: camera.near, far: camera.far },
    shadow: {
      enabled: renderer.shadowMap.enabled && ctx.sun.castShadow,
      mapSize: shadow.mapSize.toArray(),
      intensity: shadowIntensity,
      bias: shadow.bias,
    },
    toneMapping:
      renderer.toneMapping === T.ACESFilmicToneMapping ? 'ACESFilmic' : renderer.toneMapping,
    exposure: renderer.toneMappingExposure,
    ao: {
      radius: occlusion.radius.value,
      scale: occlusion.scale.value,
      thickness: occlusion.thickness.value,
      samples: occlusion.samples.value,
      blur: 'depthAwareBlur XY',
    },
    ssr: {
      source: 'current frame',
      resolve: 'roughness mip via builtinIndirectSpecularContext',
      maxDistance: reflection.maxDistance.value,
      quality: reflection.quality.value,
      thickness: reflection.thickness.value,
      intensity: reflectionIntensity,
      binaryRefine: reflection.binaryRefine,
      blurQuality: reflection.blurQuality,
      resolutionScale: reflection.resolutionScale,
      stochastic: reflection.stochastic,
      reflectNonMetals: reflection.reflectNonMetals,
      maxLuminance: reflection.maxLuminance.value,
    },
    bloom: { strength: gain, sameNumber: strength, radius, threshold },
  };
}

mkdirSync(out, { recursive: true });
const browser = await launch();
try {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost|unsupported/i.test(m.text()))
      errors.push(m.text().slice(0, 800));
  });
  await page.route('http://127.0.0.1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (path === '/favicon.ico') return route.fulfill({ status: 204 });
    assert.match(
      path,
      /^\/(?:game|build\/three\.(?:webgpu|module|core|nodes|tsl)|examples\/jsm\/tsl\/(?:display|utils)\/[A-Za-z0-9]+)\.js$/,
    );
    return route.fulfill({
      contentType: 'text/javascript',
      body: path === '/game.js' ? bundle : git(path.slice(1)),
    });
  });
  await page.goto('http://127.0.0.1/');
  const settings = await page.evaluate(setup, { ...viewport, steps });
  console.log(settings);
  const report = {
    revision,
    bundle: sha(bundle),
    ...viewport,
    steps,
    browser: browser.version(),
    ...settings,
    views: {},
    effects: {},
  };
  const capture = async (tag, preset, disable) => {
    const view = await page.evaluate((args) => globalThis.draw(args), [preset, disable]);
    await page.screenshot({ path: join(out, tag + '.png') });
    assert.deepEqual(errors, []);
    console.log(tag, view);
    return view;
  };
  if (track) {
    for (const [i, shot] of track.entries()) {
      const view = await page.evaluate((s) => globalThis.draw([0, null, s]), shot);
      assert.deepEqual(view, shot);
      await page.screenshot({ path: join(out, 'gl-' + i + '.png') });
      assert.deepEqual(errors, []);
    }
    report.motionFrames = track.length;
  } else
    for (const [index, tag] of ['hero', 'crystal', 'aerial', 'core'].entries())
      report.views[tag] = await capture(tag, index);
  if (!high && !track) {
    report.lowerRegion = [0, 500, viewport.width, viewport.height];
    for (const effect of ['ao', 'ssr', 'bloom', 'shadow']) {
      const tag = 'no-' + effect;
      assert.deepEqual(await capture(tag, 0, effect), report.views.hero);
      const diff = await frameDiff(page, join(out, 'hero.png'), join(out, tag + '.png'));
      if (effect === 'ssr' || effect === 'shadow') {
        diff.lower = await frameDiff(
          page,
          join(out, 'hero.png'),
          join(out, tag + '.png'),
          viewport.width,
          viewport.height,
          report.lowerRegion,
        );
        assert.ok(diff.lower.pixelsOver2 > 500, 'Missing ground response to ' + effect);
      }
      console.log(effect, diff);
      assert.ok(diff.pixelsOver2 > 500, 'Missing ' + effect);
      report.effects[effect] = diff;
    }
    await capture('same-number', 0, 'same-number');
    await capture('restored', 0);
    report.restored = await frameDiff(page, join(out, 'hero.png'), join(out, 'restored.png'));
    console.log('restored', report.restored);
    assert.equal(report.restored.pixelsOver2, 0, 'Restored camera and effects drifted');
  }
  write(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(out);
} finally {
  await browser.close();
}
