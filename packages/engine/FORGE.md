# Tide3D Forge (`@tide3d/engine/forge`)

Procedural asset production SDK on top of `@tide3d/three` and `@tide3d/engine`. Pure TypeScript/JavaScript with zero DOM or Canvas2D dependencies — runs identically on WebGPU and native QuickJS hosts.

```ts
import { Assets, Geometry, Materials, Parts, createForgeCache } from '@tide3d/engine/forge';

const cache = createForgeCache();

// L1: Procedural geometry & weathered PBR material
const panel = Geometry.box(4, 2, 0.08).corrugate({ spacing: 0.24, depth: 0.036 }).build({ cache });
const steel = Materials.paintedSteel({
  color: '#235A82',
  scratches: 0.4,
  edgeWear: 0.6,
  rust: 0.35,
  rustStreaks: 0.5,
  wetness: 0.8,
  seed: 1234,
  cache,
});

// L2: Reusable industrial parts
const beam = Parts.steelBeam({ length: 8, profile: 'I', cache });

// L3: Complete interactive asset with LOD, collider, decals & doors
const container = Assets.container({
  length: 12,
  color: '#245680',
  rust: 0.35,
  wear: 0.6,
  wetness: 0.8,
  logo: 'TIDE SHIPPING',
  serial: 'TIDU 482915',
  doors: 'interactive',
  collider: 'auto',
  lod: 'auto',
  seed: 42,
  cache,
});
scene.add(container.root);
container.openDoors();
```

See [examples/forge-container/main.ts](../../examples/forge-container/main.ts) and [docs/tide3d-forge.zh-CN.md](../../docs/tide3d-forge.zh-CN.md).
