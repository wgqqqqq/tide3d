// Bundle an isolated CPU kernel comparison for the QuickJS geometry_sdk test.
import { readFile } from 'node:fs/promises';
import { nativeGeometryCore } from './geometry-core.mjs';
import { build } from 'esbuild';
import { resolve } from 'node:path';

function probe(
  { PlaneGeometry, SphereGeometry, BoxGeometry, CylinderGeometry, ConeGeometry },
  installNativeGeometry,
  geometryStats,
) {
  class CustomBox extends BoxGeometry {}
  function buildSamples() {
    return [
      new PlaneGeometry(3, 9, 11.5, 4),
      new BoxGeometry(),
      new CustomBox(2, 3, 4, 3, 4, 5),
      new CylinderGeometry(0.2, 0.6, 1.2, 14, 4, false, 0.2, 4),
      new CylinderGeometry(1, 1, 1, 5, 2, true),
      new ConeGeometry(2, 4, 5),
      new SphereGeometry(3, 24, 14),
      new SphereGeometry(3, 9.2, 5.8, 0.2, 2, 0.1, 0.4),
      new SphereGeometry(0, 1, 1),
    ];
  }
  const samples = buildSamples();
  function compareAttribute(a, b) {
    return (
      a.constructor === b.constructor &&
      a.itemSize === b.itemSize &&
      a.count === b.count &&
      a.array.constructor === b.array.constructor &&
      a.array.every((v, i) => Math.abs(v - b.array[i]) <= 1e-6)
    );
  }
  function compare(a, b) {
    return (
      a.constructor === b.constructor &&
      a.type === b.type &&
      JSON.stringify(a.groups) === JSON.stringify(b.groups) &&
      JSON.stringify(a.parameters) === JSON.stringify(b.parameters) &&
      compareAttribute(a.index, b.index) &&
      ['position', 'normal', 'uv'].every((key) =>
        compareAttribute(a.attributes[key], b.attributes[key]),
      )
    );
  }
  function generate() {
    const start = __native.clock();
    new BoxGeometry(2, 3, 4, 16, 16, 16);
    new CylinderGeometry(1, 1, 1, 32, 12);
    new SphereGeometry(2, 64, 32);
    new PlaneGeometry(4, 4, 32, 32);
    return __native.clock() - start;
  }
  generate();
  const generationBefore = [generate(), generate(), generate()];
  const g = new PlaneGeometry(40, 40, 128, 128);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; ++i) p.setZ(i, Math.sin(i * 0.012) * Math.cos(i * 0.03));
  function time() {
    const start = __native.clock();
    g.computeVertexNormals();
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return __native.clock() - start;
  }
  time();
  const before = [time(), time(), time()];
  const n = g.attributes.normal,
    normals = n.array.slice(),
    version = n.version;
  const sphere = g.boundingSphere.clone(),
    box = g.boundingBox.clone();
  installNativeGeometry();
  installNativeGeometry();
  time();
  const after = [time(), time(), time()];
  generate();
  const generationAfter = [generate(), generate(), generate()];
  const generated = buildSamples();
  const matches = generated.map((item, i) => compare(samples[i], item));
  const cloned = generated[2].clone();
  const count = geometryStats().generated;
  const fallback = new PlaneGeometry('3', 1);
  const preserved =
    compare(generated[2], cloned) &&
    cloned instanceof CustomBox &&
    fallback.parameters.width === '3' &&
    count === geometryStats().generated;
  const same =
    n === g.attributes.normal &&
    n.version === version + 4 &&
    normals.every((v, i) => n.array[i] === v) &&
    sphere.equals(g.boundingSphere) &&
    box.equals(g.boundingBox);
  // A morph target must expand the bounds through the original three.js path.
  g.morphAttributes.position = [p.clone()];
  g.morphAttributes.position[0].setX(0, 999);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  globalThis.__tideReplayProbe = {
    same: same && g.boundingBox.max.x === 999 && g.boundingSphere.radius > 400,
    matches,
    preserved,
    generationBefore,
    generationAfter,
    before,
    after,
    stats: geometryStats(),
  };
}
const core = process.env.THREE_DIR
  ? resolve(process.env.THREE_DIR, 'build/three.core.js')
  : resolve('target/tide3d-three/three.core.js');
const result = await build({
  stdin: {
    resolveDir: resolve('packages/three'),
    contents:
      `import * as THREE from './three.core.js';
    import { installNativeGeometry, geometryStats } from './geometry.js';` +
      '(' +
      probe.toString() +
      ')(THREE, installNativeGeometry, geometryStats);',
  },
  plugins: [
    {
      name: 'three-core',
      setup(api) {
        api.onResolve({ filter: /^\.\/three\.core\.js$/ }, () => ({ path: core }));
        api.onLoad({ filter: /three\.core\.js$/ }, async () => ({
          contents: nativeGeometryCore(await readFile(core)),
        }));
      },
    },
  ],
  bundle: true,
  write: false,
  format: 'iife',
});
process.stdout.write(result.outputFiles[0].contents);
