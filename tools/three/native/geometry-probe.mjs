// Bundle an isolated CPU kernel comparison for the QuickJS geometry_sdk test.
import { build } from 'esbuild';
import { resolve } from 'node:path';

function probe(PlaneGeometry, installNativeGeometry, geometryStats) {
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
      `import { PlaneGeometry } from './three.core.js';
    import { installNativeGeometry, geometryStats } from './geometry.js';` +
      '(' +
      probe.toString() +
      ')(PlaneGeometry, installNativeGeometry, geometryStats);',
  },
  plugins: [
    {
      name: 'three-core',
      setup(api) {
        api.onResolve({ filter: /^\.\/three\.core\.js$/ }, () => ({ path: core }));
      },
    },
  ],
  bundle: true,
  write: false,
  format: 'iife',
});
process.stdout.write(result.outputFiles[0].contents);
