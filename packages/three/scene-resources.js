// Draw handles and disposal subscriptions belong to one renderer. A release
// dispatched during extraction is deferred until the draw leaves the backend.
export const none = new Float32Array(0);
export const noPixels = new Uint8Array(0);
export const fail = (message) => {
  throw new Error('Tide3D: ' + message);
};
export const unchanged = (a, b) => a && a.length === b.length && a.every((x, i) => x === b[i]);

export class SceneResources {
  #invalidate;
  #surfaces;
  #id = 0;
  batches = new Map();
  drawing = false;
  #watchers = new WeakMap();
  #retire = new Set();

  constructor(surfaces, invalidate) {
    this.#surfaces = surfaces;
    this.#invalidate = invalidate;
  }

  batch(key, backend, original, override, m, surface, pass) {
    let b = this.batches.get(key);
    if (!b) {
      b = { id: ++this.#id, objects: [], key, owners: new Map(), backend };
      this.batches.set(key, b);
    }
    if (!b.objects.length || b.material !== m) {
      this.#watch(b, override ?? original.material, pass);
    }
    if (!b.objects.length) {
      // The source can differ from a CPU-expanded primitive or shader bake.
      this.#watch(b, original.geometry, pass);
      if (original.isInstancedMesh) this.#watch(b, original, pass);
      this.#watch(b, m.map, pass);
      if (m.aoMapIntensity !== 0) this.#watch(b, m.aoMap, pass);
      if (surface) {
        this.#watch(b, m.roughnessMap, pass);
        this.#watch(b, m.metalnessMap, pass);
        this.#watch(b, m.normalMap ?? m.bumpMap, pass);
        if (m.isMeshPhongMaterial) this.#watch(b, m.specularMap, pass);
        this.#watch(b, m.emissiveMap, pass);
        if (m.clearcoat > 0) {
          this.#watch(b, m.clearcoatNormalMap, pass);
          this.#watch(b, m.clearcoatMap, pass);
          if (m.clearcoatRoughness > 0) this.#watch(b, m.clearcoatRoughnessMap, pass);
        }
        if (m.isMeshPhysicalMaterial && (m.metalness !== 1 || m.metalnessMap)) {
          this.#watch(b, m.specularIntensityMap, pass);
          this.#watch(b, m.specularColorMap, pass);
        }
        if (m.transmission > 0) {
          this.#watch(b, m.transmissionMap, pass);
          if (m.thickness > 0) this.#watch(b, m.thicknessMap, pass);
        }
        if (m.iridescence > 0) {
          this.#watch(b, m.iridescenceMap, pass);
          this.#watch(b, m.iridescenceThicknessMap, pass);
        }
        if (m.sheen > 0) {
          this.#watch(b, m.sheenColorMap, pass);
          this.#watch(b, m.sheenRoughnessMap, pass);
        }
        if (m.anisotropy > 0) this.#watch(b, m.anisotropyMap, pass);
        this.#watch(b, m.alphaMap, pass);
      }
    }
    return b;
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

  light(kind) {
    return this.#lights.get(kind)?.state;
  }

  clearLight(kind, counters) {
    const binding = this.#lights.get(kind);
    if (binding) this.remove(binding, counters);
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
    if (this.batches.get(batch.key) !== batch) return;
    this.batches.delete(batch.key);
    this.unwatch(batch);
    if (batch.image) batch.image.refs--;
    if (batch.surface) this.#surfaces.release(batch.backend, batch.surfaceRecords, counters);
    if (batch.uploaded && batch.backend.remove) {
      counters.transferCalls++;
      batch.backend.remove(batch.id);
    }
  }

  // Do not evict established streams on a failed incremental update. Only
  // batches that never finished their initial upload lack a usable binding.
  abort() {
    for (const batch of this.batches.values())
      if (batch.lastPass === undefined) this.#retire.add(batch);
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
    for (const light of this.#lights.values()) this.#retire.add(light);
    this.flush();
  }
}
