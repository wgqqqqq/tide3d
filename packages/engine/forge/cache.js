// Reference-counted, budget-aware resource cache and build-time bake manifest.
import { canonicalize, hashParams } from './seed.js';

export function geometryByteSize(geometry) {
  if (!geometry?.isBufferGeometry) return 0;
  let bytes = 0;
  for (const attr of Object.values(geometry.attributes)) {
    bytes += attr?.array?.byteLength ?? 0;
  }
  if (geometry.index?.array) bytes += geometry.index.array.byteLength;
  return bytes;
}

export function textureByteSize(texture) {
  if (!texture) return 0;
  const img = texture.image;
  if (img?.data?.byteLength) return img.data.byteLength;
  if (img?.width && img?.height) return img.width * img.height * 4;
  return 0;
}

export class ForgeCache {
  #entries = new Map();
  #baked = new Map();
  #clock = 0;
  #hits = 0;
  #misses = 0;
  #evictions = 0;
  #maxTextureBytes;
  #maxGeometryBytes;
  #disposed = false;

  constructor({
    maxTextureBytes = 64 * 1024 * 1024,
    maxGeometryBytes = 32 * 1024 * 1024,
  } = {}) {
    if (!Number.isFinite(maxTextureBytes) || maxTextureBytes <= 0)
      throw RangeError('Expected positive maxTextureBytes');
    if (!Number.isFinite(maxGeometryBytes) || maxGeometryBytes <= 0)
      throw RangeError('Expected positive maxGeometryBytes');
    this.#maxTextureBytes = maxTextureBytes;
    this.#maxGeometryBytes = maxGeometryBytes;
  }

  get disposed() {
    return this.#disposed;
  }

  #assertLive() {
    if (this.#disposed) throw Error('ForgeCache has been disposed');
  }

  key(kind, params) {
    return kind + ':' + hashParams(params);
  }

  acquire(kind, keyOrParams, create, { bytes = 0, dispose, recipe = null } = {}) {
    this.#assertLive();
    const id = typeof keyOrParams === 'string' ? kind + ':' + keyOrParams : this.key(kind, keyOrParams);
    let entry = this.#entries.get(id);
    if (entry) {
      this.#hits++;
      entry.refs++;
      entry.lastUsed = ++this.#clock;
      return this.#lease(entry, true);
    }
    this.#misses++;
    const value = create();
    const computedBytes =
      bytes > 0
        ? bytes
        : kind === 'geometry'
          ? geometryByteSize(value)
          : kind === 'texture'
            ? textureByteSize(value)
            : 0;
    entry = {
      id,
      kind,
      value,
      bytes: computedBytes,
      refs: 1,
      lastUsed: ++this.#clock,
      recipe: recipe ? canonicalize(recipe) : null,
      dispose:
        dispose ??
        (() => {
          if (typeof value?.dispose === 'function') value.dispose();
        }),
    };
    this.#entries.set(id, entry);
    this.#evictIfNeeded();
    return this.#lease(entry, false);
  }

  #lease(entry, cached) {
    let released = false;
    return {
      id: entry.id,
      kind: entry.kind,
      value: entry.value,
      bytes: entry.bytes,
      cached,
      recipe: entry.recipe,
      get released() {
        return released;
      },
      release: () => {
        if (released) return;
        released = true;
        entry.refs = Math.max(0, entry.refs - 1);
        entry.lastUsed = ++this.#clock;
        if (!this.#disposed) this.#evictIfNeeded();
      },
    };
  }

  #evictKind(kind, limit) {
    let total = 0;
    const unreferenced = [];
    for (const entry of this.#entries.values()) {
      if (entry.kind !== kind) continue;
      total += entry.bytes;
      if (entry.refs === 0) unreferenced.push(entry);
    }
    if (total <= limit || !unreferenced.length) return;
    unreferenced.sort((a, b) => a.lastUsed - b.lastUsed);
    for (const entry of unreferenced) {
      if (total <= limit) break;
      this.#entries.delete(entry.id);
      total -= entry.bytes;
      this.#evictions++;
      entry.dispose();
    }
  }

  #evictIfNeeded() {
    this.#evictKind('texture', this.#maxTextureBytes);
    this.#evictKind('material', this.#maxTextureBytes);
    this.#evictKind('geometry', this.#maxGeometryBytes);
  }

  /** Register pre-baked TFORGE1 packets so subsequent Materials.* calls skip synthesis. */
  registerBakedPackets(entries) {
    this.#assertLive();
    let count = 0;
    for (const entry of entries) {
      this.#baked.set(entry.key, entry);
      count++;
    }
    return count;
  }

  getBakedPacket(key) {
    return key ? this.#baked.get(key) ?? null : null;
  }

  get bakedCount() {
    return this.#baked.size;
  }

  /** Evict all entries whose active reference count is zero. */
  prune() {
    let removed = 0;
    for (const [id, entry] of [...this.#entries.entries()]) {
      if (entry.refs > 0) continue;
      this.#entries.delete(id);
      this.#evictions++;
      removed++;
      entry.dispose();
    }
    return removed;
  }

  snapshot() {
    let textureBytes = 0;
    let geometryBytes = 0;
    let materialBytes = 0;
    let activeLeases = 0;
    let textures = 0;
    let geometries = 0;
    let materials = 0;
    for (const entry of this.#entries.values()) {
      activeLeases += entry.refs;
      if (entry.kind === 'texture') {
        textureBytes += entry.bytes;
        textures++;
      } else if (entry.kind === 'geometry') {
        geometryBytes += entry.bytes;
        geometries++;
      } else if (entry.kind === 'material') {
        materialBytes += entry.bytes;
        materials++;
      }
    }
    const lookups = this.#hits + this.#misses;
    return {
      entries: this.#entries.size,
      textures,
      geometries,
      materials,
      textureBytes,
      materialBytes,
      geometryBytes,
      totalBytes: textureBytes + geometryBytes + materialBytes,
      hits: this.#hits,
      misses: this.#misses,
      hitRate: lookups > 0 ? this.#hits / lookups : 0,
      activeLeases,
      evictions: this.#evictions,
    };
  }

  /** Deterministic build-time bake manifest describing every cached recipe. */
  exportBakeManifest() {
    const entries = [...this.#entries.values()]
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((e) => ({
        id: e.id,
        kind: e.kind,
        bytes: e.bytes,
        refs: e.refs,
        recipe: e.recipe,
      }));
    return {
      format: 'tide3d-forge-bake-manifest',
      version: 1,
      entries,
    };
  }

  clear() {
    const entries = [...this.#entries.values()];
    this.#entries.clear();
    this.#baked.clear();
    let firstError;
    for (const entry of entries) {
      try {
        entry.dispose();
      } catch (err) {
        if (!firstError) firstError = err;
      }
    }
    this.#hits = 0;
    this.#misses = 0;
    this.#evictions = 0;
    if (firstError) throw firstError;
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.clear();
  }
}

export function createForgeCache(options) {
  return new ForgeCache(options);
}

export const defaultForgeCache = new ForgeCache();
