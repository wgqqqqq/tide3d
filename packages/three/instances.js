// Keep the private key shared with older SDKs. Only these adapters know
// the Rust view ABI. A new producer supplies submit without a registry.
export const instanceSource = Symbol.for('tide3d.network.regions');

// CPU queries and draw submission must agree on who owns the instance data.
export function validateInstanceSource(mesh, source) {
  const m = mesh.instanceMatrix;
  if (
    mesh.instanceColor ||
    mesh.morphTexture ||
    source.matrix !== m ||
    source.version !== m.version ||
    source.array !== m.array ||
    source.count !== mesh.count ||
    mesh.frustumCulled
  )
    throw Error(
      'Tide3D: The bound instance source owns the instance attributes, count and culling',
    );
}

function borrowedView(web, native, regional) {
  return (source, backend, batch, slot, counters, matrix) => {
    counters.boundBatches++;
    counters.boundInstances += source.count;
    if (regional) {
      counters.regionBatches++;
      counters.regionInstances += source.count;
    }
    const last = batch.state;
    const reuse =
      last?.source === source &&
      last.slot === slot &&
      matrix.length === 16 &&
      last.matrix.every((x, i) => x === matrix[i]);
    if (reuse && last.revision === source.revision && last.count === source.count) return 0;

    // Compare at the original precision but only transfer the f32 parent.
    // A failed upload must leave the previous revision available for retry.
    const parent = reuse ? last.parent : Float32Array.from(matrix);
    let bytes;
    if (typeof backend[web] === 'function')
      bytes = backend[web](batch.id, slot, parent, source.world);
    else if (typeof source.world?.[native] === 'function')
      bytes = source.world[native](batch.id, slot, parent);
    else throw Error('Tide3D: Bound instances require a compatible Tide3D renderer');
    counters.transferCalls++;
    counters.transferBytes += parent.byteLength;
    if (!reuse) batch.state = { source, slot, matrix: Array.from(matrix), parent };
    batch.state.revision = source.revision;
    batch.state.count = source.count;
    return bytes;
  };
}

const adapters = Object.freeze({
  flow: borrowedView('sync_flow', 'syncFlow', false),
  network: borrowedView('sync_network', 'syncNetwork', false),
  regions: borrowedView('sync_regions', 'syncRegions', true),
});

export function submitInstances(source, backend, batch, slot, counters, matrix) {
  // Geometry prewarming must not consume pending simulation or producer data.
  if (backend.prewarm === true) return 0;
  if (typeof source.submit === 'function')
    return source.submit(backend, batch, slot, counters, matrix, adapters);

  // Pre-protocol bindings put submit on the world or only exposed a view.
  // The original regional binding did not carry a discriminator.
  if (typeof source.world?.submit === 'function')
    return source.world.submit(backend, batch, slot, counters, matrix);
  if (source.kind === 'flow') return adapters.flow(source, backend, batch, slot, counters, matrix);
  if (source.kind === 'regions' || source.kind === undefined)
    return adapters.regions(source, backend, batch, slot, counters, matrix);
  throw TypeError('Tide3D: Bound instance source has no submit method');
}

// Compare private native matrix versions and material tints. The version is
// unique to one matrix write in this QuickJS runtime. A public array, custom
// transform or legacy backend retains the ordinary sync path.
export class InstanceRuns {
  #rows = new Float64Array(512);
  #pending = [];
  #used = 0;

  #patches = false;
  #indices = new Uint32Array(0);

  begin(patches = false) {
    this.#patches = patches;
    this.reset();
  }

  // Pending rows reference entire draw batches, including their scene
  // objects. Retain only typed scratch storage between submissions.
  reset() {
    this.#pending.length = 0;
    this.#used = 0;
  }

  queue(batch, stats) {
    const objects = batch.objects;
    const first = objects[0];
    if (
      first.isInstancedMesh ||
      !first.isObject3D ||
      !first.matrixWorld.__tideMatrixStorage?.__tideMatrixStamp
    )
      return false;
    const n = objects.length;
    let cache = batch.runs;
    let full = batch.state !== cache || !cache || cache.slot !== batch.slot || cache.count !== n;
    if (!cache || cache.tags.length < n) {
      cache = batch.runs = { tags: new Float64Array(n), tint: new Float64Array(n * 3) };
    }
    if (this.#patches && n > this.#indices.length)
      this.#indices = new Uint32Array(Math.max(n, 2 * this.#indices.length));
    let edits = 0;
    const tags = cache.tags,
      tint = cache.tint;
    // An exception or a later manual matrix must invalidate partially updated rows.
    if (batch.state === batch.runs || typeof batch.state === 'object') batch.state = null;
    for (let j = 0, k = 0; j < n; j++, k += 3) {
      const o = objects[j];
      const tag = o.matrixWorld.__tideMatrixStorage?.__tideMatrixStamp;
      if (!tag || o.id !== o.id >>> 0) return false;
      const color = batch.white ? null : (batch.override ?? o.material).color;
      const r = color ? color.r : 1,
        g = color ? color.g : 1,
        b = color ? color.b : 1;
      if (tags[j] !== tag) {
        tags[j] = tag;
        if (this.#patches) this.#indices[edits] = j;
        edits++;
      }
      if (tint[k] !== r || tint[k + 1] !== g || tint[k + 2] !== b) {
        tint[k] = r;
        tint[k + 1] = g;
        tint[k + 2] = b;
        full = true;
      }
    }
    if (!full && !edits) {
      batch.state = cache;
      stats.worldSkipped++;
      return true;
    }
    cache.count = n;
    cache.slot = batch.slot;
    // A fixed slot/count and identical tint stream let Rust patch its
    // resident world matrices. No colour or unchanged ID crosses the bridge.
    const patch = this.#patches && !full;
    const size = this.#used + 3 + (patch ? 1 + edits * 2 : n * 4);
    if (size > this.#rows.length) {
      const next = new Float64Array(Math.max(this.#rows.length * 2, size));
      next.set(this.#rows);
      this.#rows = next;
    }
    const dst = this.#rows;
    let i = this.#used;
    dst[i++] = batch.id;
    dst[i++] = batch.slot;
    if (patch) {
      dst[i++] = -n;
      dst[i++] = edits;
      for (let k = 0; k < edits; k++) {
        const at = this.#indices[k];
        dst[i++] = at;
        dst[i++] = objects[at].id;
      }
      stats.worldPatchRows += edits;
    } else {
      dst[i++] = n;
      for (let j = 0, k = 0; j < n; j++) {
        dst[i++] = objects[j].id;
        dst[i++] = tint[k++];
        dst[i++] = tint[k++];
        dst[i++] = tint[k++];
      }
    }
    this.#pending.push(batch);
    this.#used = i;
    return true;
  }

  flush(tree, backend, counters, fallback) {
    if (!this.#used) return 0;
    const packet = this.#rows.subarray(0, this.#used);
    counters.transferCalls++;
    counters.transferBytes += packet.byteLength;
    counters.worldBytes += packet.byteLength;
    const bytes = tree.syncInstances(packet);
    if (bytes == null) {
      let n = 0;
      for (const batch of this.#pending) n += fallback(backend, batch, batch.slot, counters);
      return n;
    }
    for (const batch of this.#pending) {
      batch.state = batch.runs;
      counters.worldBatches++;
      counters.worldInstances += batch.objects.length;
    }
    return bytes;
  }
}

// One pass only. A producer explicitly opts in to concatenation, and keeps
// ownership of its packing rules. Never infer compatibility from shader text.
export function groupInstances(groups, mesh, material, variant) {
  const source = mesh[instanceSource];
  const opaque =
    (material.isMeshStandardMaterial || material.isMeshBasicMaterial) &&
    !material.isNodeMaterial &&
    !material.tideProgram &&
    !material.transparent &&
    !material.transmission &&
    !material.alphaToCoverage &&
    !material.alphaTest &&
    !material.alphaHash &&
    !material.wireframe &&
    material.depthWrite &&
    material.depthTest &&
    material.colorWrite &&
    !material.stencilWrite;
  if (!opaque) return null;
  const key = 'i' + mesh.geometry.id + ':' + material.id + ':' + variant;
  const world = mesh.matrixWorld;
  const matrix = world.__tideMatrixStorage ?? world.elements;
  const first = groups.get(key);
  if (!first) {
    const batchKey = 'o' + mesh.id;
    groups.set(key, { source, matrix, count: source.count, batchKey });
    return batchKey;
  }
  if (
    source.merge !== first.source.merge ||
    source.world !== first.source.world ||
    first.count + source.count > source.merge.maxCount ||
    !first.matrix.every((v, i) => v === matrix[i])
  )
    return null;
  first.count += source.count;
  return first.batchKey;
}

// Reuse the packed rows until a mesh is removed, reordered or rebound.
// Check every original binding, including those without their own draw.
export function groupedSource(batch) {
  const objects = batch.objects;
  const cached = batch.state?.source;
  let reuse = cached?.members?.length === objects.length;
  for (let i = 0; i < objects.length; i++) {
    const mesh = objects[i],
      source = mesh[instanceSource];
    validateInstanceSource(mesh, source);
    if (reuse && cached.members[i] !== source) reuse = false;
  }
  const first = objects[0][instanceSource];
  if (objects.length === 1) return first;
  return reuse ? cached : first.merge(objects.map((mesh) => mesh[instanceSource]));
}
