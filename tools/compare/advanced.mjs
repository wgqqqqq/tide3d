// Pinned three.js examples, see THREE-LICENSE.txt. Extract only reviewed
// sections. The native ports import static triangle data, never frame state.
import { writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

export const advanced = {
  instancing_scatter: 'webgl',
  performance_renderbundle: 'webgpu',
  lights_dynamic: 'webgpu',
};

export async function dependencies(upstream, out) {
  const files = [
    'build/three.webgpu.js',
    'build/three.tsl.js',
    'build/three.nodes.js',
    ...[
      'math/MeshSurfaceSampler',
      'loaders/GLTFLoader',
      'utils/BufferGeometryUtils',
      'utils/SkeletonUtils',
      'lighting/DynamicLighting',
      'tsl/lighting/DynamicLightsNode',
      ...['Ambient', 'Directional', 'Point', 'Spot', 'Hemisphere'].map(
        (t) => 'tsl/lighting/data/' + t + 'LightDataNode',
      ),
    ].map((p) => 'examples/jsm/' + p + '.js'),
  ];
  await writeFile(out + 'package.json', '{"type":"module"}\n');
  for (const file of files) {
    const src = upstream(file)
      .toString()
      .replace(/from '([^']+)'/g, (orig, path) => {
        if (path === 'three') return "from './three.module.js'";
        if (path === 'three/webgpu') return "from './three.webgpu.js'";
        if (path === 'three/tsl') return "from './three.tsl.js'";
        if (path.startsWith('.')) return "from './" + basename(path) + "'";
        return orig;
      });
    await writeFile(out + basename(file), src);
  }
  await writeFile(out + 'Flower.glb', upstream('examples/models/gltf/Flower/Flower.glb'));
  return [...files.map((f) => basename(f)), 'Flower.glb'];
}

// Geometry-only GLB. Inputs are the literal constructor arguments in the
// Git revision. No evaluated scene scripts, material tables, poses or seeds.
export async function geometry(out, name, source) {
  const THREE = await import(pathToFileURL(out + 'three.module.js'));
  const meshes = [],
    accessors = [],
    bufferViews = [],
    data = [],
    counts = [];
  let offset = 0;
  function add(array, dim) {
    const id = accessors.length;
    const a = {
      bufferView: id,
      componentType: dim === 1 ? 5125 : 5126,
      count: array.length / dim,
      type: dim === 1 ? 'SCALAR' : 'VEC3',
    };
    if (dim === 3) {
      a.min = [Infinity, Infinity, Infinity];
      a.max = a.min.map(() => -Infinity);
      for (let i = 0; i < array.length; ++i) {
        const j = i % 3;
        a.min[j] = Math.min(array[i], a.min[j]);
        a.max[j] = Math.max(array[i], a.max[j]);
      }
    }
    accessors.push(a);
    data.push(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: array.byteLength });
    offset += array.byteLength;
    return id;
  }
  const constructors = [
    ...source
      .replace(/\/\/[^\n]*/g, '')
      .matchAll(/new THREE\.(\w+Geometry)\( *([0-9., \[\]]*) *\)/g),
  ];
  const expected = { instancing_scatter: 1, performance_renderbundle: 15, lights_dynamic: 8 };
  if (constructors.length !== expected[name]) throw Error('Geometry count changed for ' + name);
  for (const [, kind, args] of constructors) {
    const g = new THREE[kind](...JSON.parse('[' + args + ']'));
    if (name === 'instancing_scatter' && kind !== 'TorusKnotGeometry') throw Error('Missing knot');
    const pos = g.attributes.position,
      n = g.attributes.normal;
    // The official degenerate polyhedron has zero normals and covers no pixels.
    for (let i = 0; i < n.count; i++) if (!n.getX(i) && !n.getY(i) && !n.getZ(i)) n.setY(i, 1);
    const ids = g.index
      ? Uint32Array.from(g.index.array)
      : Uint32Array.from({ length: pos.count }, (_, i) => i);
    const attributes = { POSITION: add(pos.array, 3), NORMAL: add(n.array, 3) };
    meshes.push({ primitives: [{ attributes, indices: add(ids, 1) }] });
    counts.push(ids.length / 3);
  }
  const doc = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: offset }],
    meshes,
    accessors,
    bufferViews,
    nodes: meshes.map((_, mesh) => ({ mesh })),
    scenes: [{ nodes: meshes.map((_, i) => i) }],
    scene: 0,
  };
  const json = Buffer.from(JSON.stringify(doc));
  const padding = Buffer.alloc((4 - (json.length % 4)) % 4, 32),
    len = json.length + padding.length;
  const u32 = (...values) => Buffer.from(new Uint32Array(values).buffer);
  await writeFile(
    out + name + '.glb',
    Buffer.concat([
      u32(0x46546c67, 2, 28 + len + offset, len, 0x4e4f534a),
      json,
      padding,
      u32(offset, 0x004e4942),
      ...data,
    ]),
  );
  return counts;
}

export function instrumentAdvanced(name, src, cut) {
  const gpu = advanced[name] === 'webgpu';
  const imports = src
    .split('\n')
    .filter((l) => /^import /.test(l) && !/Inspector|Stats|GUI|OrbitControls/.test(l))
    .map((l) =>
      l.replace(
        /from '(.+)'/,
        (_, p) =>
          "from './" +
          (p === 'three/webgpu'
            ? 'three.webgpu.js'
            : p === 'three'
              ? 'three.module.js'
              : basename(p)) +
          "'",
      ),
    )
    .join('\n');
  const declarations = cut(
    src,
    'let camera',
    name === 'instancing_scatter' ? 'loader.load(' : 'init();',
  );
  const aspect = 'canvas.width / canvas.height';
  const render = `renderer = new THREE.${gpu ? 'WebGPURenderer' : 'WebGLRenderer'}({canvas, antialias:true});`;
  let setup, update, total;
  if (name === 'performance_renderbundle') {
    setup =
      cut(src, 'function randomizeMatrix', 'function init() {') +
      cut(src, 'const count = api.count;', 'renderer = new THREE.WebGPURenderer').replace(
        'window.innerWidth / window.innerHeight',
        aspect,
      ) +
      render +
      cut(src, 'scene = new THREE.Scene();', 'document.body.appendChild') +
      '\ninitGeometries();initMesh(count);';
    update = `const a=-tick*Math.PI/1800;
      camera.position.set(50*Math.sin(a),0,50*Math.cos(a));
      camera.lookAt(0,0,0);`;
    total = 'group.children.length - 1 + instancedMesh.count';
  } else if (name === 'lights_dynamic') {
    setup =
      cut(src, 'camera = new THREE.PerspectiveCamera', '// Renderer')
        .replace('window.innerWidth / window.innerHeight', aspect)
        .replace(/^\s*(timer|stats|document\.body).*$/gm, '') +
      render +
      `\nif(params.dynamic) renderer.lighting = new DynamicLighting();
      canvas.style.background="#000";camera.lookAt(0,2,0);\n` +
      cut(src, 'function addLight()', 'function removeLight()');
    update = 'const time = tick/60;\n' + cut(src, '// Animate lights', 'renderer.render(');
    total = 'scene.children.filter(c=>c.isMesh).length + pointLights.length';
  } else {
    setup =
      `const gltf=await loader.loadAsync('./Flower.glb');\n` +
      cut(src, 'const _stemMesh', 'resample();') +
      cut(src, 'camera = new THREE.PerspectiveCamera', 'const gui =').replace(
        'window.innerWidth / window.innerHeight',
        aspect,
      ) +
      render +
      cut(src, 'function resample()', 'function onWindowResize()')
        .replace(
          'new MeshSurfaceSampler( surface )',
          'new MeshSurfaceSampler( surface ).setRandomGenerator(random)',
        )
        .replace(/^\s*console\..*$/gm, '') +
      `\nconst initial = state; resample();let last=0;
      function step(){\n` +
      cut(src, 'for ( let i = 0; i < api.count;', 'stemMesh.instanceMatrix.needsUpdate = true;') +
      '}\n';
    update =
      `if(tick<last){state=initial;resample();last=0;}
      const time=tick/60;
      scene.rotation.x=Math.sin(time/4);scene.rotation.y=Math.sin(time/2);
      while(last<tick){step();last++;}
      ` +
      cut(
        src.slice(src.indexOf('function render()')),
        'stemMesh.instanceMatrix.needsUpdate = true;',
        'blossomMesh.computeBoundingSphere();',
      ) +
      'blossomMesh.computeBoundingSphere();';
    total = 'stemMesh.count + blossomMesh.count + 1';
  }
  const result = `${imports}
export async function create(canvas){
  let state=0x12345678;
  function random(){state=(Math.imul(1664525,state)+1013904223)>>>0;return state/4294967296;}
  ${declarations}
  ${setup}
  ${gpu ? `await renderer.init();if(!renderer.backend.isWebGPUBackend) throw Error('Expected a WebGPU device');` : ''}
  return {
    frame(tick) {
      ${update}
      renderer.render(scene,camera);
      return -1;
    },
    stats(){
      const info=renderer.info.render;
      return {instances:${total}, draws:info.${gpu ? 'drawCalls' : 'calls'}, triangles:info.triangles, backend:'${gpu ? 'WebGPU' : 'WebGL 2'}'};
    }
  };
}`;
  return result.replaceAll('Math.random()', 'random()');
}
