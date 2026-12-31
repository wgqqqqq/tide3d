import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from '../../target/tide3d-three/index.js';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});

const hook = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return {
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
      shortCircuit: true,
    };
  },
});
const forge = await import('./forge.js');
const engine = await import('./index.js');
hook.deregister();
globalThis.__tideAgent = true;
globalThis.__tideHost = { createSimulation: () => new Simulation() };

const {
  Assets,
  DecalAtlas,
  Decals,
  ForgeCache,
  Geometry,
  Materials,
  Parts,
  bakeCellArchives,
  bakeManifestToArchive,
  bakePaintedSteelMaps,
  createForgeCache,
  createRng,
  decodeBakedArchive,
  decodeKtx2Bc7,
  encodeKtx2Bc7,
  hashParams,
  loadBakedArchive,
  streamForgeCells,
  tileFbm2D,
} = forge;

test('seed PRNG, parameter hashing and seamless tileable noise are deterministic', () => {
  const a = createRng(42);
  const b = createRng(42);
  for (let i = 0; i < 32; i++) assert.equal(a(), b());
  assert.notEqual(createRng(42)(), createRng(43)());
  assert.equal(hashParams({ b: 2, a: 1 }), hashParams({ a: 1, b: 2 }));

  // Tileable fBm matches seamlessly across opposite UV boundaries.
  for (let i = 0; i < 16; i++) {
    const t = i / 16;
    assert.ok(Math.abs(tileFbm2D(0, t, 4, 4, 3, 99) - tileFbm2D(1, t, 4, 4, 3, 99)) < 1e-12);
    assert.ok(Math.abs(tileFbm2D(t, 0, 4, 4, 3, 99) - tileFbm2D(t, 1, 4, 4, 3, 99)) < 1e-12);
  }
});

test('ForgeCache deduplicates leases, tracks budgets, prunes and exports bake manifest', () => {
  const cache = createForgeCache({ maxGeometryBytes: 1000, maxTextureBytes: 1000 });
  let created = 0;
  let disposed = 0;
  const factory = () => {
    created++;
    return {
      id: created,
      dispose() {
        disposed++;
      },
    };
  };
  const l1 = cache.acquire('texture', { k: 'a' }, factory, { bytes: 600, recipe: { k: 'a' } });
  const l2 = cache.acquire('texture', { k: 'a' }, factory, { bytes: 600, recipe: { k: 'a' } });
  assert.equal(created, 1);
  assert.equal(l1.cached, false);
  assert.equal(l2.cached, true);
  assert.equal(l1.value, l2.value);

  const manifest = cache.exportBakeManifest();
  assert.equal(manifest.format, 'tide3d-forge-bake-manifest');
  assert.equal(manifest.version, 1);
  assert.equal(manifest.entries.length, 1);
  assert.deepEqual(manifest.entries[0].recipe, { k: 'a' });

  l1.release();
  l2.release();
  // Adding another 600-byte entry pushes total over 1000 -> evicts unreferenced entry 'a'.
  const l3 = cache.acquire('texture', { k: 'b' }, factory, { bytes: 600, recipe: { k: 'b' } });
  assert.equal(disposed, 1);
  assert.equal(cache.snapshot().evictions, 1);
  l3.release();
  assert.equal(cache.prune(), 1);
  assert.equal(disposed, 2);
  cache.dispose();
  assert.equal(cache.disposed, true);
});

test('L1 Geometry builds beveled boxes, corrugated steel panels, extrusions and merges cleanly', () => {
  const bevelBox = Geometry.box(4, 2, 0.2).bevel(0.02).build();
  assert.ok(bevelBox.isBufferGeometry);
  assert.ok(bevelBox.index.count > 36, 'Beveled box has chamfer faces');
  assert.deepEqual(
    Geometry.boundingSize(bevelBox).map((n) => Math.round(n * 1000) / 1000),
    [4, 2, 0.2],
  );

  const panel = Geometry.panel(4, 2, 0.04).corrugate({ spacing: 0.25, depth: 0.035 }).build();
  assert.ok(Geometry.triangleCount(panel) > 80, 'Corrugated panel generates 3D rib faces');
  const [pw, ph, pd] = Geometry.boundingSize(panel);
  assert.ok(Math.abs(pw - 4) < 1e-4);
  assert.ok(Math.abs(ph - 2) < 1e-4);
  assert.ok(pd > 0.06, 'Corrugation adds physical Z depth');

  // Verify unit-length normals
  const n = panel.attributes.normal;
  for (let i = 0; i < n.count; i++) {
    const len = Math.hypot(n.getX(i), n.getY(i), n.getZ(i));
    assert.ok(Math.abs(len - 1) < 1e-3, 'Normalized vertex normal');
  }

  const merged = Geometry.merge([bevelBox, panel]);
  assert.equal(
    Geometry.triangleCount(merged),
    Geometry.triangleCount(bevelBox) + Geometry.triangleCount(panel),
  );
  bevelBox.dispose();
  panel.dispose();
  merged.dispose();
});

test('L1 Materials synthesize coupled PBR weathering channels and share cached instances', () => {
  const clean = bakePaintedSteelMaps({
    color: '#235A82',
    rust: 0,
    rustStreaks: 0,
    edgeWear: 0,
    scratches: 0,
    dust: 0,
    wetness: 0,
    resolution: 64,
    seed: 123,
  });
  const rusted = bakePaintedSteelMaps({
    color: '#235A82',
    rust: 0.9,
    rustStreaks: 0.8,
    edgeWear: 0.8,
    scratches: 0.6,
    dust: 0.2,
    wetness: 0,
    resolution: 64,
    seed: 123,
  });
  const wet = bakePaintedSteelMaps({
    color: '#235A82',
    rust: 0.2,
    wetness: 0.95,
    resolution: 64,
    seed: 123,
  });

  const avgChannel = (buf, channel) => {
    let sum = 0;
    const n = buf.length / 4;
    for (let i = channel; i < buf.length; i += 4) sum += buf[i];
    return sum / n / 255;
  };

  // Rust increases roughness (ORM G channel) and adds orange-red shift vs blue clean paint.
  const cleanRough = avgChannel(clean.orm, 1);
  const rustedRough = avgChannel(rusted.orm, 1);
  assert.ok(rustedRough > cleanRough + 0.15, `Rusted roughness ${rustedRough} > clean ${cleanRough}`);

  // Wetness drops roughness and drives clearcoat strength (coat R channel).
  const wetRough = avgChannel(wet.orm, 1);
  const wetCoat = avgChannel(wet.coat, 0);
  assert.ok(wetRough < cleanRough, `Wet roughness ${wetRough} < clean ${cleanRough}`);
  assert.ok(wetCoat > 0.4, `Wet clearcoat ${wetCoat} should be significant`);

  // Caching returns the exact same Three material & packed ORM textures.
  const cache = createForgeCache();
  const m1 = Materials.paintedSteel({ color: '#235A82', wetness: 0.8, resolution: 64, seed: 7, cache });
  const m2 = Materials.paintedSteel({ color: '#235A82', wetness: 0.8, resolution: 64, seed: 7, cache });
  assert.equal(m1, m2);
  assert.ok(m1.isMeshPhysicalMaterial, 'Wet paintedSteel uses MeshPhysicalMaterial clearcoat');
  assert.equal(m1.roughnessMap, m1.metalnessMap);
  assert.equal(m1.roughnessMap, m1.aoMap);
  assert.equal(cache.snapshot().hits, 1);
  Materials.release(m1);
  Materials.release(m2);
  cache.dispose();
});

test('L1 Decals and DecalAtlas paint readable non-empty RGBA8 stencils without DOM', () => {
  const cache = createForgeCache();
  const side = Decals.sideStencil({ logo: 'TIDE SHIPPING', serial: 'TIDU 482915', cache });
  let opaquePixels = 0;
  const data = side.map.image.data;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 100) opaquePixels++;
  assert.ok(opaquePixels > 2000, 'Side decal painted crisp text/emblem pixels');

  const atlas = new DecalAtlas({
    entries: [
      { logo: 'TIDE SHIPPING', serial: 'TIDU 482915' },
      { logo: 'NORTHSEA LINE', serial: 'NSLU 109482' },
    ],
    tileWidth: 128,
    tileHeight: 32,
    columns: 2,
  });
  assert.equal(atlas.count, 2);
  assert.deepEqual(atlas.uvRect(0), [0, 0, 0.5, 1]);
  assert.deepEqual(atlas.uvRect(1), [0.5, 0, 1, 1]);
  atlas.dispose();
  Materials.release(side);
  cache.dispose();
});

test('L2 Parts build industrial beams, castings, hinges, locking bars and hydraulic cylinders', () => {
  const cache = createForgeCache();
  const beam = Parts.steelBeam({ length: 8, profile: 'I', cache });
  const bolt = Parts.bolt({ diameter: 0.02, cache });
  const pipe = Parts.pipe({ radius: 0.16, length: 4, cache });
  const hinge = Parts.hinge({ size: 0.12, cache });
  const casting = Parts.cornerCasting({ cache });
  const bar = Parts.lockingBar({ height: 2.2, cache });
  const cyl = Parts.hydraulicCylinder({ stroke: 1.5, extension: 0.2, cache });

  assert.ok(beam.isMesh && bolt.isMesh && pipe.isMesh && hinge.isMesh);
  assert.ok(casting.isGroup && bar.isGroup && cyl.isGroup);

  bar.userData.forgePart.setLatchAngle(0.75);
  assert.equal(bar.userData.forgePart.handlePivot.rotation.y, 0.75);
  cyl.userData.forgePart.setExtension(0.9);
  assert.ok(cyl.children[1].position.y > 1.2);

  for (const part of [beam, bolt, pipe, hinge, casting, bar, cyl]) {
    part.userData.forgePart.dispose();
  }
  cache.dispose();
});

test('L3 Assets.container delivers corrugated geometry, interactive doors, 3-tier LOD and physics collider', () => {
  const cache = createForgeCache();
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(50, 16 / 9, 0.1, 300);
  const game = new engine.Game({ systems: [engine.physics], scene, camera });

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
    resolution: 128,
    seed: 42,
    cache,
  });
  scene.add(container.root);

  // Verify 3-tier LOD triangle reduction
  const [t0, t1, t2] = container.stats.lodTriangles;
  assert.ok(t0 > t1 && t1 > t2, `Expected LOD0 (${t0}) > LOD1 (${t1}) > LOD2 (${t2})`);
  assert.ok(t2 / t0 < 0.06, `LOD2 proxy (${t2}) should be <6% of LOD0 (${t0})`);

  // Distance-based LOD selection with hysteresis
  camera.position.set(0, 2, 10);
  camera.updateMatrixWorld(true);
  assert.equal(container.updateLod(camera), 0);
  camera.position.set(0, 2, 45);
  camera.updateMatrixWorld(true);
  assert.equal(container.updateLod(camera), 1);
  camera.position.set(0, 2, 95);
  camera.updateMatrixWorld(true);
  assert.equal(container.updateLod(camera), 2);
  container.setLod(0);

  // Interactive doors swing outward smoothly
  assert.equal(container.doorsOpen, false);
  container.openDoors();
  assert.equal(container.doorsOpen, true);
  for (let i = 0; i < 60; i++) container.update(1 / 60);
  assert.ok(container.doorAngles[0] > 1.5 && container.doorAngles[1] > 1.8);
  assert.ok(container.doors.left.rotation.y > 1.5);
  assert.ok(container.doors.right.rotation.y < -1.8);

  // Auto collider attaches to @tide3d/engine physics and responds to raycast
  const body = container.attachPhysics(game);
  assert.ok(body);
  game.start();
  game.step();
  const hit = game.physics.raycast([0, 1.3, 12], [0, 0, -1], { maxDistance: 20 });
  assert.ok(hit, 'Raycast should strike container static box collider');
  assert.equal(hit.body.id, body.id);

  // Deterministic bake recipe
  assert.equal(container.bakeRecipe.kind, 'container');
  assert.equal(container.bakeRecipe.params.serial, 'TIDU 482915');

  container.dispose();
  assert.equal(container.disposed, true);
  assert.equal(cache.snapshot().activeLeases, 0, 'All ForgeCache leases released on dispose');
  game.dispose();
  cache.dispose();
});

test('L3 Assets.containerYard scales to 1,000 containers within strict texture memory budget', () => {
  const cache = createForgeCache();
  const yard = Assets.containerYard({
    count: 1000,
    seed: 2026,
    resolution: 128,
    interactiveCount: 2,
    cache,
  });

  assert.equal(yard.count, 1000);
  assert.equal(yard.instances.length, 1000);
  assert.equal(yard.interactive.length, 2);
  assert.ok(yard.stats.totalTextureBytes < 8 * 1024 * 1024, '1,000 containers stay well under 8 MiB textures');
  assert.ok(yard.stats.memorySavingsRatio > 500, `Expected >500x savings, got ${yard.stats.memorySavingsRatio}`);
  assert.ok(yard.stats.drawBatches <= 16, `Expected bounded draw batches, got ${yard.stats.drawBatches}`);
  assert.ok(yard.stats.farTriangles < yard.stats.nearTriangles * 0.12);

  yard.setLod('far');
  assert.equal(yard.lod, 'far');
  yard.setLod('near');
  assert.equal(yard.lod, 'near');

  yard.dispose();
  assert.equal(yard.disposed, true);
  assert.equal(cache.snapshot().activeLeases, 0, 'Yard disposal releases all cache leases');
  cache.dispose();
});

test('Rust/Wasm PBR synthesizer matches pure-JS output and runs through Materials API', () => {
  for (const preset of [
    'paintedSteel',
    'galvanizedSteel',
    'weatheredConcrete',
    'woodPlank',
    'rubber',
    'asphalt',
    'rock',
  ]) {
    const jsMaps = Materials.bakeMaps(preset, { resolution: 64, seed: 42, backend: 'js' });
    const rustMaps = Materials.bakeMaps(preset, { resolution: 64, seed: 42, backend: 'rust' });
    assert.equal(jsMaps.backend, 'js');
    assert.equal(rustMaps.backend, 'rust');
    assert.equal(rustMaps.baseColor.length, jsMaps.baseColor.length);
    for (const channel of ['baseColor', 'normal', 'orm', 'coat']) {
      let maxDiff = 0;
      const a = jsMaps[channel];
      const b = rustMaps[channel];
      for (let i = 0; i < a.length; i++) {
        const d = Math.abs(a[i] - b[i]);
        if (d > maxDiff) maxDiff = d;
      }
      assert.ok(maxDiff <= 3, `Expected ${preset}.${channel} Rust/JS maxDiff <= 3, got ${maxDiff}`);
    }
  }
  const cache = createForgeCache();
  const mat = Materials.paintedSteel({ color: '#245680', resolution: 64, seed: 42, cache });
  assert.equal(mat.userData.forge.backend, 'rust');
  Materials.release(mat);
  cache.dispose();
});

test('P2 Assets build articulated crane, warehouse, freighter and composed harbor with clean disposal', () => {
  const cache = createForgeCache();
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(45, 16 / 9, 0.2, 600);
  const game = new engine.Game({ systems: [engine.physics], scene, camera });

  const crane = Assets.crane({ seed: 11, resolution: 64, cache });
  crane.rotateTo(45, { immediate: true }).setTrolley(0.8, { immediate: true }).setHoist(0.6, { immediate: true });
  assert.ok(Math.abs(crane.angleDegrees - 45) < 1e-4);
  assert.equal(crane.trolley, 0.8);
  assert.equal(crane.hoist, 0.6);
  crane.setPower(false);
  assert.equal(crane.powered, false);
  crane.attachPhysics(game);

  const warehouse = Assets.warehouse({ bays: 3, seed: 12, resolution: 64, cache });
  warehouse.setPower(false);
  assert.equal(warehouse.powered, false);
  warehouse.openBays();
  for (let i = 0; i < 60; i++) warehouse.update(1 / 60);
  assert.ok(warehouse.bayOpen > 0.85);
  warehouse.attachPhysics(game);

  const freighter = Assets.freighter({ seed: 13, resolution: 64, cache });
  assert.ok(freighter.cargoCount > 0);
  freighter.update(1.5);
  freighter.setPower(false);
  assert.equal(freighter.powered, false);

  crane.dispose();
  warehouse.dispose();
  freighter.dispose();
  assert.equal(cache.snapshot().activeLeases, 0, 'P2 individual assets release all cache leases');

  const harbor = Assets.harbor({
    seed: 2026,
    warehouses: 2,
    cranes: 2,
    containers: 120,
    freighters: 1,
    resolution: 64,
    cache,
  });
  scene.add(harbor.root);
  assert.equal(harbor.cranes.length, 2);
  assert.equal(harbor.warehouses.length, 2);
  assert.equal(harbor.freighters.length, 1);
  assert.equal(harbor.stats.containers, 120);
  assert.equal(harbor.containers.length, 2);

  harbor.cranes[0].rotateTo(30);
  harbor.warehouses[0].setPower(false);
  harbor.containers[0].openDoors();
  for (let i = 0; i < 30; i++) harbor.update(1 / 60, i / 60);
  assert.ok(harbor.cranes[0].angleDegrees > 10);
  assert.equal(harbor.warehouses[0].powered, false);
  assert.ok(harbor.containers[0].doorsOpen);

  harbor.dispose();
  assert.equal(harbor.disposed, true);
  assert.equal(cache.snapshot().activeLeases, 0, 'Harbor disposal releases all cache leases');
  game.dispose();
  cache.dispose();
});

test('P3 urban, P4 coastal nature, and integrated district build and dispose cleanly', () => {
  const cache = createForgeCache();
  const road = Assets.road({ length: 40, width: 10, resolution: 64, cache });
  const lamp = Assets.streetLight({ doubleArm: true, cache });
  lamp.setPower(false);
  assert.equal(lamp.powered, false);
  const bldg = Assets.building({ floors: 5, style: 'port-hq', resolution: 64, cache });
  bldg.setPower(false);
  assert.equal(bldg.powered, false);
  const tree = Assets.tree({ style: 'broadleaf', height: 6.5, cache });
  const grove = Assets.grove({ count: 24, style: 'pine', cache });
  const rock = Assets.rock({ radius: 1.5, resolution: 64, cache });
  const ocean = Assets.ocean({ width: 120, depth: 80, segmentsX: 8, segmentsZ: 8 });
  ocean.update(1.25);

  for (const item of [road, lamp, bldg, tree, grove, rock, ocean]) item.dispose();
  assert.equal(cache.snapshot().activeLeases, 0, 'P3/P4 individual assets release all cache leases');

  const district = Assets.district({
    seed: 2026,
    containers: 60,
    cranes: 2,
    warehouses: 1,
    buildings: 4,
    trees: 20,
    rocks: 6,
    resolution: 64,
    cache,
  });
  assert.equal(district.stats.buildings, 4);
  assert.equal(district.stats.containers, 60);
  assert.equal(district.stats.trees, 20);
  district.setPower(false);
  district.update(1 / 60, 0.5);
  district.dispose();
  assert.equal(district.disposed, true);
  assert.equal(cache.snapshot().activeLeases, 0, 'District disposal releases all cache leases');
  cache.dispose();
});

test('P5 TFORGE1 offline bake archive round-trips with zero runtime synthesis', () => {
  const sourceCache = createForgeCache();
  const steel = Materials.paintedSteel({ color: '#245680', rust: 0.4, wetness: 0.7, resolution: 64, seed: 55, cache: sourceCache });
  const roadMat = Materials.asphalt({ wetness: 0.6, resolution: 64, seed: 66, cache: sourceCache });
  const manifest = sourceCache.exportBakeManifest();
  const archiveBytes = bakeManifestToArchive(manifest, { backend: 'rust' });
  const decoded = decodeBakedArchive(archiveBytes);
  assert.equal(decoded.format, 'TFORGE1');
  assert.equal(decoded.entries.length, 2);

  // Hydrate a brand-new cache from the binary archive and instantiate materials with zero synthesis!
  const runtimeCache = createForgeCache();
  const loaded = loadBakedArchive(runtimeCache, archiveBytes);
  assert.equal(loaded.count, 2);

  const steelBaked = Materials.paintedSteel({ color: '#245680', rust: 0.4, wetness: 0.7, resolution: 64, seed: 55, cache: runtimeCache });
  const roadBaked = Materials.asphalt({ wetness: 0.6, resolution: 64, seed: 66, cache: runtimeCache });
  assert.equal(steelBaked.userData.forge.backend, 'baked');
  assert.equal(roadBaked.userData.forge.backend, 'baked');
  assert.deepEqual(steelBaked.map.image.data, steel.map.image.data);
  assert.deepEqual(roadBaked.map.image.data, roadMat.map.image.data);

  Materials.release(steel);
  Materials.release(roadMat);
  Materials.release(steelBaked);
  Materials.release(roadBaked);
  sourceCache.dispose();
  runtimeCache.dispose();
});

test('Rust CSG booleans (union/subtract/intersect) and QEM decimation work through Geometry API', () => {
  // Carve a cylindrical bolt hole through a structural steel block
  const drilled = Geometry.box(2, 1, 0.4)
    .subtract(Geometry.cylinder(0.22, 0.22, 0.6, 12).rotateX(Math.PI / 2))
    .build();
  assert.ok(Geometry.triangleCount(drilled) > 24, 'CSG subtract should carve cylindrical bore');
  const [dw, dh, dd] = Geometry.boundingSize(drilled);
  assert.ok(Math.abs(dw - 2) < 1e-3 && Math.abs(dh - 1) < 1e-3 && Math.abs(dd - 0.4) < 1e-3);

  const unioned = Geometry.csg(
    'union',
    Geometry.box(2, 2, 2),
    Geometry.box(2, 2, 2).translate(1, 0, 0),
  );
  const [uw] = Geometry.boundingSize(unioned);
  assert.ok(Math.abs(uw - 3) < 1e-3);

  // QEM automatic mesh decimation on a corrugated steel panel
  const highPoly = Geometry.panel(6, 2.4, 0.03)
    .corrugate({ spacing: 0.24, depth: 0.036, bothSides: true })
    .build();
  const hiTris = Geometry.triangleCount(highPoly);
  const simplified = Geometry.simplify(highPoly, { ratio: 0.3 });
  const loTris = Geometry.triangleCount(simplified);
  assert.ok(loTris < hiTris * 0.45 && loTris >= 20, `Expected QEM reduction from ${hiTris} to ${loTris}`);
  const [sw, sh] = Geometry.boundingSize(simplified);
  assert.ok(Math.abs(sw - 6) < 0.05 && Math.abs(sh - 2.4) < 0.05);

  drilled.dispose();
  unioned.dispose();
  highPoly.dispose();
  simplified.dispose();
});

test('TFORGE2 BC7 4:1 compressed archive and KTX2 v2.0 export/decode round-trip cleanly', () => {
  const sourceCache = createForgeCache();
  const steel = Materials.paintedSteel({ color: '#245680', rust: 0.4, wetness: 0.7, resolution: 64, seed: 55, cache: sourceCache });
  const manifest = sourceCache.exportBakeManifest();

  const v1Bytes = bakeManifestToArchive(manifest, { backend: 'rust', codec: 'rgba8' });
  const v2Bytes = bakeManifestToArchive(manifest, { backend: 'rust', codec: 'bc7' });
  assert.ok(v2Bytes.byteLength < v1Bytes.byteLength / 3, `BC7 ${v2Bytes.byteLength} vs RGBA8 ${v1Bytes.byteLength}`);

  const decoded = decodeBakedArchive(v2Bytes);
  assert.equal(decoded.format, 'TFORGE2');
  assert.equal(decoded.codec, 'bc7');

  const rtCache = createForgeCache();
  const loaded = loadBakedArchive(rtCache, v2Bytes);
  assert.equal(loaded.codec, 'bc7');
  const bakedMat = Materials.paintedSteel({ color: '#245680', rust: 0.4, wetness: 0.7, resolution: 64, seed: 55, cache: rtCache });
  assert.equal(bakedMat.userData.forge.backend, 'baked');

  // Standalone Khronos KTX2 v2.0 BC7 container round-trip
  const ktx2 = encodeKtx2Bc7(steel.map.image.data, 64, 64, { srgb: true });
  assert.equal(ktx2[0], 0xab);
  assert.equal(ktx2[1], 0x4b);
  assert.equal(ktx2.byteLength, 160 + 64 * 64);
  const decodedRgba = decodeKtx2Bc7(ktx2);
  assert.equal(decodedRgba.byteLength, 64 * 64 * 4);

  Materials.release(steel);
  Materials.release(bakedMat);
  sourceCache.dispose();
  rtCache.dispose();
});

test('WorldPartition streamForgeCells streams TFORGE2 BC7 cell chunks with zero leak across round-trips', async () => {
  const cells = [
    { key: '0,0', x: 5, z: 5, color: '#245680', seed: 101 },
    { key: '1,0', x: 25, z: 5, color: '#7d2c22', seed: 202 },
    { key: '2,0', x: 45, z: 5, color: '#1f5c4d', seed: 303 },
    { key: '3,0', x: 65, z: 5, color: '#b57422', seed: 404 },
  ];

  // Offline bake each cell into a TFORGE2 BC7 .tfb chunk
  const chunks = bakeCellArchives(
    cells,
    (cell, cache) => Assets.container({ length: 6, color: cell.color, resolution: 64, seed: cell.seed, cache }),
    { codec: 'bc7', backend: 'rust' },
  );
  assert.equal(chunks.size, 4);

  const scene = new T.Scene();
  const mountedBackends = [];
  const stream = streamForgeCells({
    cellSize: 20,
    nearRadius: 1,
    farRadius: 1,
    budgetBytes: 12 * 1024 * 1024,
    concurrency: 2,
    items: cells,
    async fetchArchive(cell) {
      return chunks.get(cell.key) ?? null;
    },
    mountCell(cell, cellCache) {
      const item = cell.items[0];
      const box = Assets.container({
        length: 6,
        color: item.color,
        resolution: 64,
        seed: item.seed,
        cache: cellCache,
      });
      mountedBackends.push(box.materials.paint.userData.forge.backend);
      scene.add(box.root);
      return box;
    },
  });

  // Walk camera back and forth across all 4 cells (10 round trips)
  for (let trip = 0; trip < 5; trip++) {
    for (const cx of [5, 25, 45, 65, 45, 25]) {
      stream.update(cx, 5);
      await stream.whenIdle();
    }
  }
  const snap = stream.snapshot();
  assert.ok(snap.loadedChunks >= 4, `Expected streamed chunks, got ${snap.loadedChunks}`);
  assert.ok(snap.retiredCells >= 4, `Expected evicted cells on travel, got ${snap.retiredCells}`);
  assert.ok(
    mountedBackends.every((b) => b === 'baked'),
    `All streamed cells must load from TFORGE2 with zero runtime synthesis: ${mountedBackends.slice(0, 6)}`,
  );

  stream.dispose();
  assert.equal(stream.snapshot().activeCells, 0);
  assert.equal(stream.snapshot().activeLeases, 0);
  assert.equal(scene.children.length, 0);
});
