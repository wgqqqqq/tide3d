import { visitFactors } from './physical-factors.js';

// Draw handles and disposal subscriptions belong to one renderer. A release
// dispatched during extraction is deferred until the draw leaves the backend.
export const none = new Float32Array(0);
export const noPixels = new Uint8Array(0);
export const fail = (message) => {
  throw new Error('Tide3D: ' + message);
};
export function unchanged(a, b) {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Budget only inactive handles. Count the packed mesh, base RGBA8 pixels
// and source instance records, not driver allocations or JS object graphs.
const maxHiddenBytes = 32 * 1024 * 1024;
const maxHiddenBatches = 128;
const scenePasses = 120;
const targetPasses = 4;

export class SceneResources {
  #invalidate;
  #surfaces;
  #id = 0;
  batches = new Map();
  // The style index is mutable, but resident group indices follow the
  // lifetime of draw handles. Rekeying a style must not reorder its peers.
  #order = new Set();
  #commands;
  #hidden = new Map();
  #hiddenBytes = 0;
  #nextExpiry = 0;
  #scene;
  #target;
  drawing = false;
  #watchers = new WeakMap();
  #retire = new Set();

  constructor(surfaces, invalidate) {
    this.#surfaces = surfaces;
    this.#invalidate = invalidate;
  }

  // Keep a contiguous execution order until a handle enters or leaves the
  // active set. A rekey alone doesn't change an existing handle's ordinal.
  get drawOrder() {
    return (this.#commands ??= [...this.#order]);
  }

  // A uniform edit can change a style key without changing the mesh. Only
  // move an unclaimed handle owned exclusively by this geometry and material.
  // A shared handle may still be needed by a retained span later in this pass.
  #restyle(key, previous, backend, original, material, scene, pass) {
    const b = this.batches.get(previous);
    if (
      !b || b.drawPass === pass || b.lastScene !== scene || b.lastTarget ||
      b.backend !== backend || b.source !== original.geometry || b.material !== material ||
      b.owners.size !== 2 || !b.owners.has(material) || !b.owners.has(b.source) ||
      b.override || b.white || b.surface || b.screen || b.shade || !b.geometry?.solid
    ) return;
    this.batches.delete(previous);
    b.key = key;
    return b;
  }

  batch(key, backend, original, override, m, surface, pass, previous, scene) {
    let b = this.batches.get(key);
    if (!b) {
      b = this.#hidden.get(key);
      if (b) this.#take(b);
      else if (previous) b = this.#restyle(key, previous, backend, original, m, scene, pass);
      if (!b) {
        const scratch = [];
        b = { id: ++this.#id, objects: scratch, scratch, key, owners: new Map(), backend };
      }
      this.batches.set(key, b);
      if (!this.#order.has(b)) {
        this.#order.add(b);
        this.#commands = undefined;
      }
    }
    // First touch starts the draw. Retained draws can instead adopt their
    // existing list directly in replaySpan, without a global reset walk.
    if (b.drawPass !== pass) {
      b.drawPass = pass;
      if (b.scratch.length) b.scratch.length = 0;
      b.objects = b.scratch;
      b.frameSpan = null;
    } else if (b.objects !== b.scratch) {
      // The borrowed list may include future spans. Copy only its visited
      // prefix, bounded by the actual count rather than the JS argument limit.
      for (let i = 0; i < b.borrowed; i++) b.scratch.push(b.objects[i]);
      b.objects = b.scratch;
    }
    if (original.isInstancedMesh) this.#watch(b, original, pass);
    if (!b.objects.length || b.material !== m) {
      this.#watch(b, override ?? original.material, pass);
    }
    if (!b.objects.length) {
      // The source can differ from a CPU-expanded primitive or shader bake.
      this.#watch(b, original.geometry, pass);
      this.#watch(b, m.map, pass);
      if (m.aoMapIntensity !== 0) this.#watch(b, m.aoMap, pass);
      if (surface) {
        visitFactors(m, (name) => this.#watch(b, m[name], pass));
        this.#watch(b, m.normalMap ?? m.bumpMap, pass);
        if (m.isMeshPhongMaterial) this.#watch(b, m.specularMap, pass);
        this.#watch(b, m.emissiveMap, pass);
        if (m.clearcoat > 0) this.#watch(b, m.clearcoatNormalMap, pass);
        this.#watch(b, m.alphaMap, pass);
      }
    }
    return b;
  }

  // A guarded span already owns its batch and has no textures or instance
  // sources. Live objects can share it, and culling can remove just one
  // material. Renew only this span's owners and re-enrol newcomers.
  renewBatch(batch, materials, pass, first) {
    if (!batch.backend.remove) return;
    const owners = batch.owners;
    if (first) {
      if (owners.has(batch.source)) owners.set(batch.source, pass);
      else this.#watch(batch, batch.source, pass);
    }
    for (const material of materials) {
      if (owners.has(material)) owners.set(material, pass);
      else this.#watch(batch, material, pass);
    }
  }

  #take(batch) {
    this.#hidden.delete(batch.key);
    this.#hiddenBytes -= batch.cacheBytes;
  }

  // A missing draw in the same scene and target is a genuine removal.
  // Other targets may see different terrain. Preserve their short grace
  // period even for view-dependent meshes that cannot span scene changes.
  hide(batch, scene, target, pass, counters) {
    batch.scratch.length = 0;
    batch.objects = batch.scratch;
    batch.frameSpan = null;
    if (batch.lastPass === undefined) return false;
    // Keep the explicit per-view lifetime of independent surface images.
    // A cached source mesh must still have live disposal subscriptions.
    batch.reusable =
      batch.staticMesh &&
      !!batch.geometry &&
      batch.owners.has(batch.source) &&
      batch.owners.has(batch.material) &&
      (!batch.material.map || batch.owners.has(batch.material.map)) &&
      !batch.surfaceRecords?.some(Boolean);
    const crossScene = batch.lastScene !== scene && batch.reusable;
    if (!crossScene && batch.lastTarget === target) return false;
    // Native point quads bypass the regular vertex packer.
    const meshBytes = batch.geometry
      ? batch.vertexBytes + batch.indexBytes + batch.baseBytes
      : batch.triangles * (2 * 32 + 3 * 4);
    batch.cacheBytes = meshBytes + batch.instanceCapacity * 68;
    if (batch.cacheBytes > maxHiddenBytes) {
      counters.geometryCacheEvictions++;
      return false;
    }
    // Empty the backend draw, including producer-owned output. On return
    // every path must republish instances, even at an unchanged revision.
    batch.state = null;
    batch.backend.sync(batch.id, 0, none, none, none);
    counters.transferCalls++;
    this.batches.delete(batch.key);
    this.#order.delete(batch);
    this.#commands = undefined;
    batch.hiddenAt = pass;
    this.#hidden.set(batch.key, batch);
    this.#hiddenBytes += batch.cacheBytes;
    this.#nextExpiry = 0;
    return true;
  }

  sweep(scene, target, pass, counters) {
    // Once a view is stable, including retained replays, the oldest expiry
    // is the only reason to walk the inactive handles again.
    if (this.#scene !== scene || this.#target !== target || pass >= this.#nextExpiry) {
      this.#scene = scene;
      this.#target = target;
      this.#nextExpiry = Infinity;
      for (const batch of this.#hidden.values()) {
        const crossScene = batch.lastScene !== scene && batch.reusable;
        const expires = batch.hiddenAt + (crossScene ? scenePasses : targetPasses);
        if (!crossScene && batch.lastTarget === target) this.remove(batch, counters);
        else if (pass >= expires) {
          this.remove(batch, counters);
          counters.geometryCacheEvictions++;
        } else this.#nextExpiry = Math.min(this.#nextExpiry, expires);
      }
      this.#trim(counters);
    }
    counters.geometryCacheBatches = this.#hidden.size;
    counters.geometryCacheBytes = this.#hiddenBytes;
  }

  // A restored batch leaves the map, so insertion order is least
  // recently used first. Visible batches never compete for this budget.
  #trim(counters) {
    while (this.#hidden.size > maxHiddenBatches || this.#hiddenBytes > maxHiddenBytes) {
      this.remove(this.#hidden.values().next().value, counters);
      counters.geometryCacheEvictions++;
    }
  }

  // A shared geometry, material or texture has one listener per renderer.
  // Bindings belong to a batch generation, not its reusable draw key.
  #watch(batch, resource, pass) {
    if (!batch.backend.remove || !resource?.addEventListener) return;
    // EventDispatcher lazily installs a listener table. Sealed imported
    // objects without one are still evicted when absent from the next pass.
    if (!resource._listeners && !Object.isExtensible(resource)) return;
    if (!batch.owners.has(resource)) {
      let record = this.#watchers.get(resource);
      if (!record) {
        const batches = new Set();
        const release = () => {
          if (this.#watchers.get(resource) !== record) return;
          for (const member of batches) this.#retire.add(member);
          if (!this.drawing) this.flush();
        };
        record = { batches, release };
        this.#watchers.set(resource, record);
        resource.addEventListener('dispose', release);
      }
      record.batches.add(batch);
    }
    batch.owners.set(resource, pass);
  }

  unwatch(batch, keepPass) {
    // All prior owners are still present. New ones were enrolled by batch().
    // Disposal and eviction omit keepPass and always release subscriptions.
    if (keepPass !== undefined && batch.retainedOwners === keepPass) return;
    for (const [resource, pass] of batch.owners) {
      if (pass === keepPass) continue;
      batch.owners.delete(resource);
      const record = this.#watchers.get(resource);
      record.batches.delete(batch);
      if (!record.batches.size) {
        this.#watchers.delete(resource);
        resource.removeEventListener('dispose', record.release);
      }
    }
  }

  // Environment and projector bind groups live outside the mesh batches.
  #lights = new Map();
  // The Rust renderer owns residency and may evict at any time. Keep at
  // most three revision records and their disposal subscriptions here.
  #probes = new Map();

  recallEnvironment(matches, counters) {
    for (const binding of this.#probes.values()) {
      const { backend, state } = binding;
      if (!matches(state)) continue;
      counters.transferCalls++;
      if (backend.environment_bind(state.handle)) {
        // Intensity and rotation are view state, never part of a cache hit.
        state.intensity = state.yaw = undefined;
        counters.environmentCacheHits++;
        return state;
      }
      // A byte-budget eviction or an unrendered warmup expired this handle.
      this.remove(binding, counters);
    }
  }

  light(kind) {
    return this.#lights.get(kind)?.state;
  }

  clearLight(kind, counters) {
    const binding = this.#lights.get(kind);
    if (!binding) return;
    if (binding.state.handle) {
      binding.backend.environment_bind(0);
      this.#lights.delete(kind);
      counters.transferCalls++;
    } else this.remove(binding, counters);
  }

  trackEnvironment(texture, backend, state, counters) {
    const kind = 'environment';
    if (!state.handle) return this.trackLight(kind, texture, backend, state);
    let binding = this.#probes.get(state.handle);
    if (binding && this.#lights.get(kind) === binding && binding.texture === texture) return;
    if (binding) {
      this.#probes.delete(state.handle);
      if (binding.texture !== texture) {
        this.unwatch(binding);
        binding.texture = texture;
      }
    } else {
      binding = { kind, texture, backend, state, owners: new Map() };
    }
    this.#lights.set(kind, binding);
    this.#watch(binding, texture, 0);
    for (const old of this.#probes.values()) {
      const previous = old.state;
      if (
        (previous.source === state.source &&
          (previous.version !== state.version || previous.image !== state.image)) ||
        (old.texture === texture &&
          (previous.source !== state.source || previous.pmremVersion !== state.pmremVersion))
      )
        this.remove(old, counters);
    }
    this.#probes.set(state.handle, binding);
    if (this.#probes.size > 3) this.remove(this.#probes.values().next().value, counters);
  }

  trackLight(kind, texture, backend, state) {
    const old = this.#lights.get(kind);
    if (old?.texture === texture) {
      old.state = state;
      return;
    }
    if (old) this.unwatch(old);
    const binding = { kind, texture, backend, state, owners: new Map() };
    this.#lights.set(kind, binding);
    this.#watch(binding, texture, 0);
  }

  remove(batch, counters) {
    if (batch.kind && batch.state.handle) {
      const { handle } = batch.state;
      if (this.#probes.get(handle) !== batch) return;
      this.#probes.delete(handle);
      if (this.#lights.get(batch.kind) === batch) this.#lights.delete(batch.kind);
      this.unwatch(batch);
      batch.backend.environment_release(handle);
      counters.transferCalls++;
      return;
    }
    if (batch.kind) {
      if (this.#lights.get(batch.kind) !== batch) return;
      this.#lights.delete(batch.kind);
      this.unwatch(batch);
      if (batch.kind === 'environment') {
        batch.backend.environment_image(0, 0, noPixels, false, false);
      } else {
        batch.backend.projector_image(0, 0, noPixels, false);
      }
      counters.transferCalls++;
      return;
    }
    if (this.#hidden.get(batch.key) === batch) this.#take(batch);
    else if (this.batches.get(batch.key) === batch) {
      this.batches.delete(batch.key);
      this.#order.delete(batch);
      this.#commands = undefined;
    } else return;
    this.unwatch(batch);
    if (batch.image) batch.image.refs--;
    if (batch.surface) this.#surfaces.release(batch.backend, batch.surfaceRecords, counters);
    if (batch.uploaded && batch.backend.remove) {
      counters.transferCalls++;
      batch.backend.remove(batch.id);
    }
  }

  // Preserve established streams on a failed incremental update. New and
  // partially restored draws have no usable active instance binding.
  abort() {
    // A later upload can fail after the outgoing scene has been hidden.
    this.#trim({ transferCalls: 0, geometryCacheEvictions: 0 });
    for (const batch of this.batches.values())
      if (batch.lastPass === undefined || batch.hiddenAt !== undefined) this.#retire.add(batch);
  }

  flush() {
    if (!this.#retire.size) return;
    this.#invalidate();
    const pending = [...this.#retire];
    this.#retire.clear();
    const counters = { transferCalls: 0 };
    for (const batch of pending) this.remove(batch, counters);
  }

  dispose() {
    for (const batch of this.batches.values()) this.#retire.add(batch);
    for (const batch of this.#hidden.values()) this.#retire.add(batch);
    for (const light of this.#lights.values()) this.#retire.add(light);
    for (const probe of this.#probes.values()) this.#retire.add(probe);
    this.flush();
  }
}
