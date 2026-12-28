// Read only pinned Git objects. Do not edit or execute the user's three.js checkout.
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { advanced, dependencies, geometry, instrumentAdvanced } from './advanced.mjs';
import { resolve } from 'node:path';

const revision = '9f75186752b0f456519e854f49f326e368bfa956';
const checkout = resolve(process.env.THREE_DIR || '../three.js');
const out = 'target/compare/';
const scenes = [
  'geometry_cube',
  'instancing_dynamic',
  'instancing_raycast',
  ...Object.keys(advanced),
];
function upstream(file) {
  try {
    return execFileSync('git', ['-C', checkout, 'show', revision + ':' + file], {
      maxBuffer: 4 << 20,
    });
  } catch {
    throw Error(`Missing ${file} at ${revision} in ${checkout}. See docs/compare.md.`);
  }
}

function cut(src, start, end) {
  const a = src.indexOf(start),
    b = src.indexOf(end, a + 1);
  if (a < 0 || b < a) throw Error('Unrecognized example section: ' + start);
  return src.slice(a, b);
}

// Keep the official scene and per-instance loops. Only replace DOM, timers,
// orbit input and random sources, so each implementation sees the same frames.
function instrument(name, source) {
  const cube = name === 'geometry_cube',
    pick = name === 'instancing_raycast';
  const declarations = cut(source, 'let camera', 'init();').replace(
    'parseInt( window.location.search.slice( 1 ) ) || 10',
    '10',
  );
  const body = cut(source, 'function init() {', pick ? 'const gui =' : 'window.addEventListener(')
    .replace('function init() {', '')
    .replace('window.innerWidth / window.innerHeight', 'canvas.width / canvas.height')
    .replaceAll('Math.random()', 'random()')
    .replace(
      /(new THREE.TextureLoader\(\)|loader)\.load\(\s*'textures\//,
      "await $1.loadAsync( './",
    )
    .replace(
      /^\s*(renderer\.(setPixelRatio|setSize|setAnimationLoop)|document\.body|timer[ .]).*$/gm,
      '',
    );
  const render = 'renderer = new THREE.WebGLRenderer({canvas, antialias:true});';
  const init = pick
    ? body + '\n' + render
    : body.replace(/renderer = new THREE.WebGLRenderer\(.*;/, render);
  if (!init.includes(render) || (!pick && !init.includes('loadAsync')))
    throw Error('Unrecognized loader');
  let draw;
  if (pick) {
    // Reuse the upstream Raycaster, white-color guard and instance upload.
    draw = `mouse.set(x,y);
    const a = Math.PI/4 + yaw, b = THREE.MathUtils.clamp(Math.asin(1/Math.sqrt(3))+pitch,-Math.PI/2+1e-6,Math.PI/2-1e-6);
    const r = Math.sqrt(300);
    camera.position.set(r*Math.cos(b)*Math.sin(a),r*Math.sin(b),r*Math.cos(b)*Math.cos(a));
    camera.lookAt(0,0,0);
    camera.updateMatrixWorld();
    ${cut(source, 'raycaster.setFromCamera(', 'renderer.render(').replace('Math.random()', 'random()')}`;
  } else if (cube) {
    draw = cut(source, 'mesh.rotation.x', 'renderer.render(').replaceAll('+= ', '= tick * ');
  } else {
    // Analytic equivalent of the example's 3 s interval + 2 s sinusoidal tween.
    // The camera up vector stays vertical on both sides.
    draw = `const time = tick/60;
    const cycle = Math.floor(time/3);
    nextColorIndex = cycle % 3;
    currentColorIndex = Math.max(0,cycle-1) % 3;
    animation.t = cycle === 0 ? 0 : 1 - Math.cos(Math.min(2,time%3)*Math.PI/4);
    ${cut(source, 'camera.position.x =', 'renderer.render(')
      .replace(/camera\.up\.x = .*;/, '')
      // Also restore the initial palette on seeks before the first tween.
      .replaceAll('if ( animation.t > 0 ) ', '')}`;
  }
  return `import * as THREE from './three.module.js';
${cube || pick ? '' : "import { RoomEnvironment } from './RoomEnvironment.js';"}
export async function create(canvas) {
  let state = 0x12345678;
  function random(){ state = (Math.imul(1664525,state) + 1013904223) >>> 0; return state/4294967296; }
  ${declarations}
  ${init}
  return {
    frame(tick,x,y,yaw,pitch){
      ${draw}
      renderer.render(scene,camera);
      return ${pick ? 'intersection[0]?.instanceId ?? -1' : '-1'};
    },
    stats(){
      return {instances: mesh.count ?? 1, draws: renderer.info.render.calls,
              triangles:renderer.info.render.triangles, textures:renderer.info.memory.textures};
    }
  };
}`;
}

await mkdir(out, { recursive: true });
for (const file of ['three.module.js', 'three.core.js'])
  await writeFile(out + file, upstream('build/' + file));
for (const file of ['crate.gif', 'edge3.jpg'])
  await writeFile(out + file, upstream('examples/textures/' + file));
await writeFile(out + 'THREE-LICENSE.txt', upstream('LICENSE'));
await writeFile(
  out + 'RoomEnvironment.js',
  upstream('examples/jsm/environments/RoomEnvironment.js')
    .toString()
    .replace("from 'three'", "from './three.module.js'"),
);
const assets = await dependencies(upstream, out);
const lines = (src) => src.split('\n').filter((l) => l.trim() && !l.trim().startsWith('//')).length;
const manifest = { revision, three: JSON.parse(upstream('package.json')).version, scenes: {} };
for (const name of scenes) {
  const file = 'examples/' + (advanced[name] || 'webgl') + '_' + name + '.html';
  const raw = cut(upstream(file).toString(), '<script type="module">', '</script>')
    .split('\n')
    .slice(1)
    .map((l) => l.replace(/^\t{3}/, ''))
    .join('\n')
    .trim();
  const shapes = advanced[name] ? await geometry(out, name, raw) : undefined;
  if (shapes) assets.push(name + '.glb');
  const rust = (await readFile('examples/common/' + name + '.rs', 'utf8'))
    .split('#[cfg(test)]')[0]
    .trim();
  const js = advanced[name] ? instrumentAdvanced(name, raw, cut) : instrument(name, raw);
  const shared = advanced[name] ? lines(await readFile('examples/common/advanced.rs', 'utf8')) : 0;
  manifest.scenes[name] = {
    file,
    shapes,
    shared,
    backend: advanced[name] === 'webgpu' ? 'WebGPU' : 'WebGL 2',
    official: lines(raw),
    js: lines(js),
    rs: lines(rust),
  };
  await writeFile(out + name + '.js', js);
  await writeFile(out + name + '.txt', raw);
  await writeFile(out + name + '.rs.txt', rust);
}

for (const file of ['index.html', 'compare.css', 'compare.js', 'host.js', 'sample.html'])
  await copyFile('examples/compare/' + file, out + file);
for (const file of ['tide3d.js', 'tide3d_bg.wasm'])
  await copyFile('target/web/' + file, out + file);
// Do not display measurements from an older binary or a different input sequence.
const hash = createHash('sha256').update(JSON.stringify(manifest));
for (const file of [
  'tide3d_bg.wasm',
  'tide3d.js',
  'host.js',
  ...assets,
  ...scenes.map((n) => n + '.js'),
])
  hash.update(await readFile(out + file));
for (const script of ['bench', 'serve', 'advanced', 'prepare'])
  hash.update(await readFile('tools/compare/' + script + '.mjs'));
manifest.build = hash.digest('hex').slice(0, 16);
await writeFile(out + 'manifest.json', JSON.stringify(manifest, null, 2));
const previous = await readFile(out + 'results.json', 'utf8')
  .then(JSON.parse)
  .catch(() => null);
if (previous?.build !== manifest.build) await writeFile(out + 'results.json', 'null');
console.log('Prepared ' + out + ' from ' + revision);
