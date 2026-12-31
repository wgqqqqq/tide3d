// CPU-only QuickJS regression. Use cargo test -p tide3d-js --lib --release
// tree::tree_sdk -- --ignored --nocapture for comparative timing.
import { readFile } from 'node:fs/promises';
import { nativeTreeCore } from './tree-core.mjs';
import { build } from 'esbuild';
import { resolve } from 'node:path';

function probe(T, TransformSync, Visibility) {
  const packet = {
    createTransformTree() {
      const { update } = __native.createTransformTree();
      return { update };
    },
  };
  const oldSync = new TransformSync(),
    sync = new TransformSync();
  const scene = new T.Scene(),
    items = [];
  for (let i = 0; i < 6509; i++) {
    const item = new T.Object3D();
    item.rotation.set(i / 7, 0.3, 0.9);
    item.position.set(i, -i, i % 8);
    item.scale.set(1, 2, -1);
    items.push(item);
    (i % 16 ? items[i - (i % 16)] : scene).add(item);
  }
  for (let i = 0; i < 364; i++) {
    const item = new T.Object3D();
    item.matrixAutoUpdate = false;
    scene.add(item);
  }
  scene.updateMatrixWorld();
  // Implicit render follows explicit world queries. Matrix4.copy, compose and
  // multiplyMatrices must invalidate the private stamp without leaking arrays.
  const first = sync.update(__native, scene);
  const still = sync.update(__native, scene);
  for (let i = 0; i < 148; i++) items[i * 16 + 1].position.x++;
  const sparse = sync.update(__native, scene);
  const expected = items.map((x) => x.matrixWorld.clone());
  const elements = items[1].matrixWorld.elements;
  elements.fill(999);
  sync.update(__native, scene);
  let same =
    first.matrixNodes === 6510 &&
    still.matrixChecks === 0 &&
    still.matrixScanned === 0 &&
    still.matrixRetained === 6510 &&
    sparse.matrixScanned === 148 &&
    sparse.matrixRetained === 6362 &&
    sparse.matrixChecks === 148 * 32 &&
    sparse.matrixReads === 0 &&
    sparse.matrixWrites === 0 &&
    sparse.matrixDeferred === 148 * 4 &&
    sparse.matrixFlushed === 0 &&
    sparse.matrixVisited === 148 &&
    elements === items[1].matrixWorld.elements &&
    expected.every((m, i) => m.equals(items[i].matrixWorld));
  oldSync.update(packet, scene);
  function run(native) {
    const start = __native.clock();
    let stats;
    for (let f = 0; f < 12; f++) {
      for (let i = 0; i < 148; i++) items[i * 16 + 1].position.x = f;
      stats = native ? sync.update(__native, scene) : oldSync.update(packet, scene);
    }
    const meanMs = (__native.clock() - start) / 12;
    for (let i = 0; i < items.length; i++) expected[i].copy(items[i].matrixWorld);
    scene.updateMatrixWorld();
    same &&= expected.every((m, i) => m.equals(items[i].matrixWorld));
    return { meanMs, stats };
  }
  const cases = [run(false), run(true), run(true), run(false)];
  const overlay = new T.Scene(),
    camera = new T.PerspectiveCamera(),
    label = new T.Object3D();
  overlay.add(camera);
  camera.add(label);
  let calls = 0;
  label.updateMatrixWorld = function (force) {
    calls++;
    T.Object3D.prototype.updateMatrixWorld.call(this, force);
  };
  const custom = sync.update(__native, overlay);
  delete label.updateMatrixWorld;
  overlay.position.z = 3;
  const resumed = sync.update(__native, overlay);
  same &&=
    calls === 1 &&
    custom.matrixPath === 'js' &&
    resumed.matrixNativeScan &&
    resumed.matrixFallbacks === 1 &&
    camera.matrixWorldInverse.elements[14] === -3;
  // Reparent a retained object and verify the new parent propagates before returning.
  overlay.add(items[1]);
  const moved = sync.update(__native, overlay);
  same &&=
    moved.matrixUpdates === 1 &&
    elements === items[1].matrixWorld.elements &&
    elements[14] === items[1].position.z + 3;
  const actor = new T.SkinnedMesh(),
    bone = new T.Bone(),
    held = new T.Mesh();
  const skeletonScene = new T.Scene();
  skeletonScene.add(actor);
  actor.add(bone);
  bone.add(held);
  actor.rotation.set(0.4, 1, 0.7);
  actor.scale.set(0.5, -2, 1.5);
  bone.position.set(3, 4, -5);
  actor.bindMatrix.makeTranslation(0, 5, 6);
  const inverse = actor.bindMatrixInverse.elements;
  for (const mode of [T.AttachedBindMode, T.DetachedBindMode]) {
    actor.bindMode = mode;
    held.position.x += 2;
    bone.matrixWorld.elements.fill(0);
    const pass = sync.update(__native, skeletonScene);
    const snapshot = [actor.bindMatrixInverse, held.matrixWorld, bone.matrixWorld].map((m) =>
      m.clone(),
    );
    skeletonScene.updateMatrixWorld();
    same &&=
      pass.matrixNativeScan &&
      pass.matrixSkins === 1 &&
      pass.matrixNodes === 4 &&
      pass.matrixFallbacks === 0 &&
      inverse === actor.bindMatrixInverse.elements &&
      snapshot[0].equals(actor.bindMatrixInverse) &&
      snapshot[1].equals(held.matrixWorld) &&
      snapshot[2].equals(bone.matrixWorld);
  }
  bone.updateMatrixWorld = function (force) {
    T.Object3D.prototype.updateMatrixWorld.call(this, force);
  };
  same &&= sync.update(__native, skeletonScene).matrixPath === 'js';
  const clean = new T.Scene();
  const parent = new T.Object3D();
  const child = new T.Object3D();
  clean.add(parent);
  parent.add(child);
  child.position.x = 3;
  const init = sync.update(__native, clean);
  const idle = sync.update(__native, clean);
  parent.position.x = 2;
  const changed = sync.update(__native, clean);
  const foreign = new TransformSync();
  parent.position.x = 7;
  foreign.update(__native, clean);
  parent.position.x = 2;
  const repaired = sync.update(__native, clean);
  const retained = child.matrixWorld.elements;
  same &&= retained[12] === 5;
  retained[12] = 90;
  const exposed = sync.update(__native, clean);
  same &&=
    init.matrixUpdates === 3 &&
    idle.matrixChecks === 0 &&
    idle.matrixVisited === 0 &&
    changed.matrixEdits === 1 &&
    changed.matrixVisited === 2 &&
    repaired.matrixEdits === 0 &&
    exposed.matrixChecks === 16 &&
    exposed.matrixReads === 16 &&
    exposed.matrixWrites === 1 &&
    retained === child.matrixWorld.elements &&
    retained[12] === 5;
  // Explicit updates alter tracked arrays, even when a pose is restored
  // before the next render. Public replacement must also opt out permanently.
  child.position.x = 14;
  child.updateMatrix();
  child.position.x = 3;
  const overwritten = sync.update(__native, clean);
  const replacement = Array(16).fill(42);
  parent.matrixWorld.elements = replacement;
  const replaced = sync.update(__native, clean);
  same &&=
    overwritten.matrixWrites === 1 &&
    child.matrix.elements[12] === 3 &&
    replaced.matrixWrites === 16 &&
    replacement === parent.matrixWorld.elements &&
    replacement[12] === 2;
  const m = Object.preventExtensions(new T.Object3D().matrix);
  const data = m.elements;
  same &&= Array.isArray(data) && m.elements === data;
  // The retained view resolves ids in the newly scanned tree, including
  // reordering without TRS edits and removal from a still-live scene.
  const extra = new T.Object3D();
  clean.add(extra);
  sync.update(__native, clean);
  const tree = sync.nativeTree(clean);
  const plane = new Float64Array(24);
  plane.set([-1, 0, 0, 1]);
  const cull = (commands = []) => tree.cull(plane, 1, new Float64Array(commands));
  same &&= cull([0, extra.id, 0, 0, 0, 0.5, 0]).mask[0] === 1;
  clean.children.reverse();
  sync.update(__native, clean);
  same &&= cull().mask[0] === 1;
  parent.add(extra);
  sync.update(__native, clean);
  same &&= cull().mask[0] === 2;
  extra.matrixAutoUpdate = false;
  sync.update(__native, clean);
  same &&= cull().unresolved === 1;
  parent.remove(extra);
  sync.update(__native, clean);
  same &&= cull().mask[0] === 0;
  // Exercise the actual Rust tree -> retained bounds -> SDK mask end to end.
  // Independent three.core frusta provide a reference for every decision.
  const view = new Visibility();
  const grove = new T.Scene(),
    group = new T.Group(),
    box = new T.BoxGeometry();
  grove.add(group);
  const plants = Array.from({ length: 256 }, (_, i) => {
    const mesh = new T.Mesh(box);
    mesh.position.set((i % 16) - 8, Math.floor(i / 16) - 8, -8);
    mesh.castShadow = i % 5 === 0;
    group.add(mesh);
    return mesh;
  });
  const perspective = new T.PerspectiveCamera(55, 1.6, 0.1, 100);
  const shadow = new T.Frustum().setFromProjectionMatrix(perspective.projectionMatrix);
  const frames = [];
  for (let tick = 0; tick < 20; tick++) {
    if (tick === 2) plants[2].position.x += 16;
    if (tick === 3) plants[3].castShadow = true;
    if (tick === 4) group.rotation.y = 0.3;
    if (tick === 5) group.children.reverse();
    if (tick === 6) plants.reverse();
    if (tick === 7) box.boundingSphere.radius += 0.1;
    if (tick === 8) plants[2].matrixAutoUpdate = false;
    if (tick === 9) plants[2].matrixAutoUpdate = true;
    if (tick === 10) grove.add(plants[0]);
    if (tick > 10) plants[tick].scale.y += tick;
    perspective.position.x = Math.sin(tick) * 4;
    perspective.updateMatrixWorld();
    const frustum = new T.Frustum().setFromProjectionMatrix(
      new T.Matrix4().multiplyMatrices(
        perspective.projectionMatrix,
        perspective.matrixWorldInverse,
      ),
    );
    const light = tick % 2 ? shadow : null;
    const stats = { transferBytes: 0, transferCalls: 0 };
    sync.update(__native, grove);
    const mask = view.test(__native, plants, frustum, light, stats, sync.nativeTree(grove));
    // Also run the upstream matrix traversal to catch stale transform state.
    grove.updateMatrixWorld();
    for (let j = 0; j < plants.length; j++) {
      const o = plants[j];
      const expected = frustum.intersectsObject(o) || (o.castShadow && light?.intersectsObject(o));
      same &&= mask[j] === (!o.matrixAutoUpdate ? 0 : expected ? 1 : 2);
    }
    frames.push([stats.renderWorldEdits, stats.renderWorldTransforms, stats.renderWorldFallbacks]);
  }
  same &&=
    frames[0][0] === 256 &&
    frames[1][0] === 0 &&
    frames[1][1] === 0 &&
    frames[2][0] === 0 &&
    frames[2][1] === 1 &&
    frames[3][0] === 1 &&
    frames[4][1] === 256 &&
    frames[7][0] === 256 &&
    frames[8][2] === 1;
  // Exercise references obtained before the first bind, scalar edits,
  // update overrides and generation changes. Every expected world matrix
  // is verified against the ordinary traversal.
  const owned = new T.Scene();
  const moving = new T.Group();
  const tip = new T.Object3D();
  const aliases = [moving.position, moving.rotation, tip.quaternion, tip.scale];
  owned.add(moving);
  moving.add(tip);
  for (let i = 0; i < 64; i++) owned.add(new T.Object3D());
  const ev = () => sync.update(__native, owned);
  ev();
  const quiet = ev();
  aliases[0].x = 1;
  aliases[0].x = 2;
  aliases[1].set(0.5, 0.2, -0.6);
  aliases[2].set(0.3, 0, 0.5, 0.9).normalize();
  aliases[3].set(-2, 3, 1);
  const mixed = ev();
  const localCopy = tip.matrix.clone();
  const worldCopy = tip.matrixWorld.clone();
  owned.updateMatrixWorld();
  same &&=
    quiet.matrixScanned === 0 &&
    quiet.matrixRetained === 67 &&
    mixed.matrixScanned === 2 &&
    mixed.matrixEdits === 2 &&
    mixed.matrixUpdates === 2 &&
    localCopy.equals(tip.matrix) &&
    worldCopy.equals(tip.matrixWorld);
  ev();
  const publicData = tip.matrixWorld.elements;
  ev();
  publicData[1] = 700;
  const fixed = ev();
  same &&= fixed.matrixWrites === 1 && worldCopy.equals(tip.matrixWorld);
  let overrides = 0;
  moving.updateMatrix = function () {
    overrides++;
    T.Object3D.prototype.updateMatrix.call(this);
  };
  const fallback = ev();
  delete moving.updateMatrix;
  const restored = ev();
  same &&= fallback.matrixPath === 'js' && overrides === 1 && restored.matrixScanned === 67;
  moving.matrixAutoUpdate = false;
  const manual = ev();
  moving.matrixAutoUpdate = true;
  const rebound = ev();
  same &&= manual.matrixFallbacks === 1 && rebound.matrixNodes === 67;
  const oldX = publicData[12];
  Object.defineProperty(publicData, '12', {
    get: () => oldX,
    set: () => {
      throw Error('custom write');
    },
    configurable: true,
  });
  aliases[0].x = 8;
  let threw = false;
  try {
    ev();
  } catch (error) {
    threw = error.message === 'custom write';
  }
  delete publicData[12];
  const recovered = ev();
  same &&= threw && recovered.matrixScanned === 67 && publicData[12] === 8;
  const small = new T.Scene();
  const immutable = new T.Group();
  Object.preventExtensions(immutable.position);
  small.add(immutable);
  sync.update(__native, small);
  immutable.position.x = 5;
  const safe = sync.update(__native, small);
  same &&= safe.matrixScanned === 2 && immutable.matrixWorld.elements[12] === 5;
  // Hidden parents prune subtrees. Layers only suppress a single item.
  const garden = new T.Scene();
  const groups = [new T.Group(), new T.Group()];
  garden.add(...groups, new T.AmbientLight());
  const leaves = Array.from({ length: 64 }, (_, i) => {
    const child = new T.Mesh();
    groups[i & 1].add(child);
    return child;
  });
  const extract = () => {
    const c = {
      ...sync.update(__native, garden),
      nodesVisited: 0,
      extractionPasses: 0,
      extractionReuses: 0,
      transferBytes: 0,
      transferCalls: 0,
    };
    const expected = [], actual = [];
    let visited = 0;
    function push(items, node) {
      if ((node.isMesh || node.isLight) && node.layers.test(camera.layers)) items.push(node.id);
    }
    garden.traverseVisible((o) => {
      visited++;
      push(expected, o);
    });
    sync.visit(garden, c, (o) => push(actual, o));
    same &&= JSON.stringify(actual) === JSON.stringify(expected) && visited === c.nodesVisited;
    return c;
  };
  const firstView = extract();
  groups[0].visible = false;
  groups[0].visible = true;
  groups[1].visible = undefined;
  groups[1].visible = true;
  const cachedView = extract();
  groups[0].visible = false;
  groups[1].layers.set(2);
  leaves[1].layers.set(3);
  const hidden = extract();
  leaves[2].visible = false;
  leaves[2].visible = true;
  leaves[2].visible = false;
  const edit = extract();
  groups[0].visible = true;
  extract();
  camera.layers.set(3);
  const layer = extract();
  groups[0].add(leaves[3]);
  const changedParent = extract();
  groups[0].traverseVisible = function (fn) { fn(this); };
  const overridden = extract();
  delete groups[0].traverseVisible;
  groups[0].matrixAutoUpdate = false;
  const customBranch = extract();
  groups[0].matrixAutoUpdate = true;
  const resumedView = extract();
  garden.visible = false;
  const emptyView = extract();
  same &&= firstView.extractionPasses === 1 && firstView.extractionCandidates === 65 &&
    cachedView.extractionReuses === 1 && cachedView.transferBytes === 0 &&
    hidden.extractionEdits === 1 && hidden.extractionCandidates === 33 &&
    edit.extractionEdits === 1 && layer.extractionReuses === 1 &&
    changedParent.extractionReuses === 0 && overridden.extractionPasses === 0 &&
    customBranch.extractionPasses === 0 && resumedView.extractionPasses === 1 &&
    emptyView.nodesVisited === 0 && emptyView.extractionCandidates === 0;
  globalThis.__tideReplayProbe = {
    extraction: { firstView, cachedView, hidden, edit, overridden, resumedView },
    mixed,
    fixed,
    recovered,
    same,
    cases,
    still,
    sparse,
    repaired,
    exposed,
    visibility: frames,
  };
}

function probeCollect(T, TransformSync) {
  const sync = new TransformSync();
  const scene = new T.Scene();
  const root = new T.Group();
  const sun = new T.AmbientLight();
  const items = [new T.Mesh(), new T.Line(), new T.Points(), new T.Sprite()];
  const sky = new T.Mesh();
  sky.isSky = true;
  sky.tideAtmosphere = () => [];
  scene.add(root, sun, sky);
  root.add(...items);
  root.layers.disableAll();
  const a = new T.PerspectiveCamera(), b = new T.PerspectiveCamera();
  b.layers.set(31);
  const original = items[0].layers;
  items[1].layers = original;
  function check(ok, name) {
    if (!ok) throw Error('Layered scene extraction: ' + name);
  }
  function draw(camera = a, fallback = false) {
    const counters = {
      ...sync.update(__native, scene),
      nodesVisited: 0, extractionPasses: 0, extractionReuses: 0,
      extractionMapped: 0, extractionLayerEdits: 0, transferCalls: 0, transferBytes: 0,
    };
    const view = sync.collect(scene, camera, counters);
    if (fallback) {
      check(view === null, 'expected public traversal');
      return;
    }
    check(!!view, 'expected native scene');
    const objects = [], lights = [];
    let daylight, count = 0;
    scene.traverseVisible((node) => {
      count++;
      if (!node.layers.test(camera.layers)) return;
      if (node.isSky && node.tideAtmosphere) daylight = node;
      else if (node.isLight) lights.push(node);
      else if (node.isMesh || node.isLine || node.isPoints || node.isSprite) objects.push(node);
    });
    const same = (xs, ys) => xs.length === ys.length && xs.every((x, i) => x === ys[i]);
    check(count === counters.nodesVisited && same(view.objects, objects) &&
      same(view.lights, lights) && view.daylight === daylight, 'public traversal parity');
    return { ...view, counters };
  }
  const first = draw();
  items[0].position.x = 3;
  const idle = draw();
  check(first.objects === idle.objects && first.lights === idle.lights &&
    idle.counters.transferCalls === 0 && idle.counters.extractionMapped === 0, 'reuse');
  original.set(31);
  const shared = draw();
  check(shared.counters.extractionLayerEdits === 2 && shared.objects !== idle.objects, 'shared');
  draw(b);
  items[0].layers = new T.Layers();
  draw(b);
  original.mask = -1;
  check(draw().counters.extractionLayerEdits === 1, 'replace layers');
  root.visible = false;
  const hidden = draw();
  items[0].layers.disableAll();
  items[1].visible = false;
  check(draw().objects === hidden.objects, 'hidden edit');
  root.visible = true;
  draw();
  root.children = root.children.slice().reverse();
  draw();
  scene.add(items[2]);
  draw();
  sun.layers.test = () => false;
  draw(a, true);
  delete sun.layers.test;
  draw();
  const custom = new T.Layers();
  Object.defineProperty(custom, 'mask', { get() { return 1; } });
  sun.layers = custom;
  draw(a, true);
  sun.layers = new T.Layers();
  draw();
  const customCamera = new T.PerspectiveCamera();
  customCamera.layers = custom;
  draw(customCamera, true);
  const dynamic = new T.Group();
  Object.defineProperty(dynamic, 'isMesh', { get() { throw Error('dynamic type getter'); } });
  scene.add(dynamic);
  draw(a, true);
  scene.remove(dynamic);
  const sky2 = new T.Mesh();
  sky2.isSky = true;
  sky2.tideAtmosphere = sky.tideAtmosphere;
  scene.add(sky2);
  draw(a, true);
  sky2.visible = false;
  draw();
  root.traverseVisible = function (visit) { visit(this); };
  draw(a, true);
  delete root.traverseVisible;
  scene.remove(sky2);
  draw();
  return { initial: first.counters, idle: idle.counters, shared: shared.counters };
}

// This probe exercises the actual QuickJS SDK and native tree. A script
// holding a Vector3 alias must not trigger eager reads on future draws.
function probeBehavior(T, TransformSync, SceneBehavior) {
  globalThis.__tideHost = __native;
  const scene = new T.Scene(), first = new TransformSync(), other = new TransformSync();
  const root = new T.Group(), alternate = new T.Group(), lamp = { strength: 0 };
  scene.add(root, alternate);
  const nodes = Array.from({ length: 128 }, () => new T.Object3D());
  root.add(...nodes);
  alternate.position.x = 11;
  const child = nodes[15], vector = child.position, orientation = child.quaternion;
  const before = first.update(__native, scene);
  const guard = first.retainedTransforms(scene);
  const graph = new SceneBehavior(({ time, input, transform, bind }) => {
    const x = input('x');
    for (const [i, node] of nodes.entries()) transform(node, {
      position: { x: x.add(i) },
      rotation: { y: time },
      scale: { z: -2 },
    });
    bind(lamp, 'strength', x);
  });
  function check(ok, label) {
    if (!ok) throw Error('Pose integration failed at ' + label);
  }
  check(before.poseResolved === 0 && guard && !guard.valid(), 'attachment');
  check(graph.directPoses === nodes.length, 'selection ' + graph.directPoses);
  check(graph.update(0, { x: 3 }) === 385 && graph.directChanges === 384, 'first write');
  const initial = first.update(__native, scene);
  check(initial.poseResolved === 128 && child.matrixWorld.elements[12] === 18, 'capture');
  graph.update(2, { x: 5 });
  graph.update(3, { x: 6 });
  const delta = first.update(__native, scene);
  check(delta.poseResolved === 128 && delta.poseChanged === 128, 'coalesced update');
  check(child.matrixWorld.elements[12] === 21 && lamp.strength === 6, 'mixed');
  const idle = first.update(__native, scene);
  check(idle.poseChanged === 0 && !idle.matrixUpdates, 'idle');
  check(graph.poseReads === 0, 'zero public readback');
  check(vector.x === 21 && orientation.y === Math.sin(1.5) && child.rotation.y === 3, 'alias');
  check(graph.poseReads === 1, 'single lazy read');
  alternate.add(child);
  graph.update(4, { x: 2 });
  for (const owner of [first, other, first]) {
    check(owner.update(__native, scene).poseResolved === 128, 'renderer switch');
    check(child.matrixWorld.elements[12] === 28, 'reparent');
  }
  const reads = graph.poseReads;
  check(reads === 1 && child.getWorldPosition(new T.Vector3()).x === 28, 'explicit query');
  check(graph.poseReads === 2, 'query snapshot');
  graph.update(0, { x: 0 });
  graph.dispose();
  check(child.position === vector && vector.x === 15 && orientation === child.quaternion, 'handback');
  vector.x = 10;
  const after = first.update(__native, scene);
  check(after.poseResolved === 0 && child.matrixWorld.elements[12] === 21, 'ordinary update');
  vector.x++;
  check(first.update(__native, scene).matrixScanned === 1 && child.matrixWorld.elements[12] === 22,
    'restored subscription');
  // Attach from a matrix setter during initial publication, after Rust
  // has captured slots but before any native subscription exists.
  const root2 = new T.Scene(), late = new T.Object3D();
  root2.add(late);
  late.position.x = 2;
  let stored = 0, bound;
  Object.defineProperty(late.matrixWorld.elements, '12', {
    configurable: true,
    get() { return stored; },
    set(x) {
      stored = x;
      bound ??= new SceneBehavior(({ transform, time }) => {
        transform(late, { position: { x: time } });
      });
    },
  });
  first.update(__native, root2);
  bound.update(17);
  check(first.update(__native, root2).poseResolved === 1 && stored === 17, 'late attachment');
  bound.dispose();
  return { initial, delta, idle, readsBeforeQuery: reads };
}

// The first read belongs to the reader, not the frame producer. Check union
// masks across untouched frames, hot-reader fallback, real Matrix4 aliasing,
// explicitly replaced arrays, owner replacement and retired traversal slots.
function probeDeferred(T, TransformSync) {
  const scene = new T.Scene(), sync = new TransformSync();
  const group = new T.Group(), child = new T.Object3D();
  scene.add(group);
  group.add(child);
  sync.update(__native, scene);
  const world = child.matrixWorld, local = group.matrix;
  function check(ok, label) {
    if (!ok) throw Error('Deferred matrix failure: ' + label);
  }
  group.position.x = 4;
  const first = sync.update(__native, scene);
  group.position.y = 5;
  const second = sync.update(__native, scene);
  check(first.matrixDeferred === 3 && second.matrixDeferred === 3, 'claim');
  check(!(first.matrixWrites || second.matrixWrites || second.matrixFlushed), 'no eager writes');
  const copy = new T.Matrix4().copy(world);
  check(copy.elements[12] === 4 && copy.elements[13] === 5, 'coalesced offsets');
  group.position.z = 7;
  const warm = sync.update(__native, scene);
  check(warm.matrixFlushed === 2 && warm.matrixWrites === 0 && warm.matrixDeferred === 3, 'warmup');
  check(copy.copy(world).elements[14] === 7, 'second pull');
  group.position.z = 8;
  const mixed = sync.update(__native, scene);
  check(mixed.matrixFlushed === 1 && mixed.matrixWrites === 1 && mixed.matrixDeferred === 2, 'mixed');
  check(world.elements[14] === 8 && world.elements[12] === 4, 'hot final');
  const before = new T.Matrix4().copy(local);
  check(before.elements[12] === 4 && before.elements[13] === 5 && before.elements[14] === 8, 'local');
  const replacement = new T.Matrix4().elements;
  group.matrixWorld.elements = replacement;
  sync.update(__native, scene);
  check(replacement === group.matrixWorld.elements && replacement[13] === 5, 'replace');
  const newcomer = new T.Object3D();
  scene.add(newcomer);
  sync.update(__native, scene);
  newcomer.position.set(5, 6, 9);
  sync.update(__native, scene);
  const held = newcomer.matrixWorld;
  scene.remove(newcomer);
  const swapped = new T.Object3D();
  swapped.position.x = 99;
  scene.add(swapped);
  sync.update(__native, scene);
  check(held.elements[12] === 5 && held.elements[14] === 9, 'retired');
  check(swapped.matrixWorld.elements[12] === 99, 'reused slot');
  return { first, second, warm, mixed };
}

const core = process.env.THREE_DIR
  ? resolve(process.env.THREE_DIR, 'build/three.core.js')
  : resolve('target/tide3d-three/three.core.js');
const result = await build({
  stdin: {
    resolveDir: resolve('packages/three'),
    contents: `
  import * as T from './three.core.js';
  import { TransformSync } from './tree.js';
  import { Visibility } from './visibility.js';
  import { SceneBehavior } from './scene-behavior.js';
  try {
    (${probe})(T,TransformSync,Visibility);
    globalThis.__tideReplayProbe.deferred = (${probeDeferred})(T,TransformSync);
    globalThis.__tideReplayProbe.poses = (${probeBehavior})(T,TransformSync,SceneBehavior);
    globalThis.__tideReplayProbe.layered = (${probeCollect})(T,TransformSync);
  } catch (err) {
    globalThis.__tideReplayProbe = { same: false, error: String(err), stack: err.stack };
  }`,
  },
  plugins: [
    {
      name: 'three-core',
      setup(api) {
        api.onLoad({ filter: /three\.core\.js$/ }, async () => ({
          contents: nativeTreeCore(await readFile(core, 'utf8')),
        }));
        api.onResolve({ filter: /^\.\/three\.core\.js$/ }, () => ({ path: core }));
      },
    },
  ],
  bundle: true,
  write: false,
  format: 'iife',
});
process.stdout.write(result.outputFiles[0].contents);
