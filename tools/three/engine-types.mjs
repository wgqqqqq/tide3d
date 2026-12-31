// Match bundleGame and packaged projects, including optional SDK subpaths.
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const engine = createRequire(import.meta.url)('../../packages/engine/package.json');
export const engineTypes = Object.fromEntries(
  Object.entries(engine.exports).map(([key, entry]) => [
    engine.name + key.slice(1),
    [resolve('packages/engine', entry.types)],
  ]),
);
engineTypes['@tide3d/three/webgpu'] = [resolve('target/tide3d-three/webgpu.d.ts')];
