// Bundle an isolated CPU kernel comparison for the QuickJS geometry_sdk test.
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { nativeGeometryCore } from './geometry-core.mjs';
import { build } from 'esbuild';
import { resolve } from 'node:path';

function probe(
  { PlaneGeometry, SphereGeometry, BoxGeometry, CylinderGeometry, ConeGeometry, Matrix4 },
  installNativeGeometry,
  geometryStats,
  heightfieldGeometry,
  route,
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
  const options = { seed: 0xffffffff, origin: [-48, 19], segments: 128, octaves: 5 };
  const map = new Float32Array([0, 3, 6, 12, 18]).subarray(1);
  const samples3d =
    route ??
    Array.from({ length: 1941 }, (_, i) => ({
      x: i * 0.25,
      y: 2 * Math.sin(i * 0.02) + 4,
      z: 180 * Math.cos(i * 0.006),
    }));
  const points = new Float32Array(samples3d.length * 3);
  let xmin = Infinity,
    zmin = Infinity,
    xmax = -Infinity,
    zmax = -Infinity;
  samples3d.forEach(({ x, y, z }, i) => {
    points.set([x, y, z], 3 * i);
    xmin = Math.min(xmin, x);
    xmax = Math.max(xmax, x);
    zmin = Math.min(zmin, z);
    zmax = Math.max(zmax, z);
  });
  const roadOptions = {
    segments: 128,
    origin: [xmin, zmin],
    heights: new Float32Array(129 * 129),
    road: { points, width: 7.2, shoulder: 12 },
  };
  function terrain() {
    const start = __native.clock();
    const field = heightfieldGeometry(48, 24, options);
    const gridMs = __native.clock() - start;
    const mat = new Matrix4().makeScale(-2, 0.25, 0.75);
    mat.elements[7] = 0.001;
    mat.elements[12] = 27;
    const pos = field.attributes.position;
    const a = pos.array;
    const t = __native.clock();
    field.applyMatrix4(mat);
    const transformMs = __native.clock() - t;
    const custom = heightfieldGeometry(1, 1, { segments: 1, heights: map });
    const startRoad = __native.clock();
    const road = heightfieldGeometry(xmax - xmin, zmax - zmin, roadOptions);
    const roadMs = __native.clock() - startRoad;
    return {
      road,
      roadMs,
      field,
      custom,
      gridMs,
      transformMs,
      retained: pos === field.attributes.position && pos.array === a && pos.version === 1,
    };
  }
  const reference = terrain();
  installNativeGeometry();
  installNativeGeometry();
  const native = terrain();
  let customWrites = 0;
  const attr = native.field.attributes.position.clone();
  const write = attr.setXYZ;
  attr.setXYZ = function (...args) {
    customWrites++;
    return write.apply(this, args);
  };
  attr.applyMatrix4(new Matrix4());
  let rejected = 0;
  for (const params of [
    { segments: 0 },
    { road: { width: 1, points: new Float32Array(9) } },
    { segments: 1024 },
    { octaves: 13 },
    { segments: 2, heights: map },
    { segments: 1, heights: new Float32Array([0, 1, NaN, 0]) },
  ]) {
    try {
      heightfieldGeometry(1, 1, params);
    } catch {
      rejected++;
    }
  }
  const world = {
    same:
      reference.retained &&
      native.retained &&
      customWrites === attr.count &&
      rejected === 6 &&
      native.road.attributes.position.array.some((v, i) => i % 3 === 1 && v !== 0) &&
      compare(reference.road, native.road) &&
      compare(reference.field, native.field) &&
      compare(reference.custom, native.custom),
    roadSource: route ? 'hillclimb' : 'synthetic',
    roadPoints: samples3d.length,
    roadMs: [reference.roadMs, native.roadMs],
    gridMs: [reference.gridMs, native.gridMs],
    transformMs: [reference.transformMs, native.transformMs],
  };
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
    world,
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
const hill = process.env.TIDE_HILL_ROUTE;
if (hill) {
  const git = (...args) => execFileSync('git', ['-C', hill, ...args], { encoding: 'utf8' }).trim();
  if (
    git('rev-parse', 'HEAD') !== 'd96aff341aef9ce7e31f3fe7f741f42d114af35a' ||
    git('status', '--porcelain')
  )
    throw new Error('Expected clean Hillclimb checkout at d96aff3');
}
const result = await build({
  alias: hill ? { '@': resolve(hill, 'src') } : undefined,
  stdin: {
    resolveDir: resolve('packages/three'),
    contents:
      `import * as THREE from './three.core.js';
    import { installNativeGeometry, geometryStats, heightfieldGeometry } from './geometry.js';` +
      (hill
        ? `import { TrackSpline } from '@/game/track/TrackSpline';
        import { getStageDef } from '@/game/track/stages';
        const route = new TrackSpline(getStageDef('borbera-sprint')).getAllSamples();`
        : 'const route=null;') +
      '(' +
      probe.toString() +
      ')(THREE, installNativeGeometry, geometryStats, heightfieldGeometry, route);',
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
