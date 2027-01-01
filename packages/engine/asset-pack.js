import { loadTexture } from './texture-loader.js';
import { disposeAll } from './resource.js';

function aborted(request) {
  return Boolean(request?.cancelled || request?.signal?.aborted);
}

function abortError() {
  const err = new Error('Asset request aborted');
  err.name = 'AbortError';
  return err;
}

function normalizeProvider(raw) {
  if (!raw) return null;
  if (typeof raw.manifestJson === 'function' && typeof raw.read === 'function') {
    const manifest = JSON.parse(raw.manifestJson());
    return {
      manifest,
      read: (id) => raw.read(id),
      hostStats: () => (typeof raw.statsJson === 'function' ? JSON.parse(raw.statsJson()) : null),
    };
  }
  if (raw.manifest && typeof raw.read === 'function') {
    return {
      manifest: raw.manifest,
      read: (id) => raw.read(id),
      hostStats: () => (typeof raw.stats === 'function' ? raw.stats() : null),
    };
  }
  throw new TypeError('TIDE_ASSET_PACK expected a host asset pack provider');
}

function applyTextures(root, entries) {
  if (!entries.length) return;
  const bySlot = new Map(entries);
  const wildcard = bySlot.get('*');
  root.traverse((node) => {
    if (!node.isMesh || !node.material) return;
    for (const mat of [node.material].flat()) {
      if (!mat) continue;
      const tex =
        bySlot.get(mat.name) ??
        bySlot.get(node.name) ??
        (wildcard && !mat.map ? wildcard : undefined);
      if (tex) {
        mat.map = tex;
        mat.needsUpdate = true;
      }
    }
  });
}

/**
 * Open the host-managed external asset pack, or wrap an explicit provider.
 * Returns `null` when the game was built without an external `asset-manifest.json`.
 */
export function openAssetPack(provider) {
  const resolved = normalizeProvider(provider ?? globalThis.__tideAssetPack);
  return resolved ? new AssetPack(resolved) : null;
}

export class AssetPack {
  #provider;
  #manifest;
  #entries = new Map();
  #sdkStats = new Map();
  #inFlightBytes = new Map();
  #textures = new Map();
  #modelsLoaded = 0;
  #modelsDisposed = 0;
  #disposed = false;

  constructor(provider) {
    const normalized = normalizeProvider(provider);
    if (!normalized || normalized.manifest?.version !== 1 || !Array.isArray(normalized.manifest.entries)) {
      throw new TypeError('TIDE_ASSET_MANIFEST expected v1 manifest with entries');
    }
    this.#provider = normalized;
    const frozenEntries = normalized.manifest.entries.map((entry) => {
      const copy = Object.freeze({
        id: entry.id,
        path: entry.path,
        version: entry.version ?? '',
        bytes: entry.bytes ?? 0,
        kind: entry.kind ?? 'binary',
        deps: Object.freeze([...(entry.deps ?? [])]),
      });
      this.#entries.set(copy.id, copy);
      return copy;
    });
    this.#manifest = Object.freeze({
      version: 1,
      entries: Object.freeze(frozenEntries),
    });
  }

  get manifest() {
    return this.#manifest;
  }

  has(id) {
    return this.#entries.has(id);
  }

  entry(id) {
    return this.#entries.get(id);
  }

  #stat(id) {
    let rec = this.#sdkStats.get(id);
    if (!rec) {
      rec = { requests: 0, bytesRead: 0, failures: 0, lastError: null };
      this.#sdkStats.set(id, rec);
    }
    return rec;
  }

  /**
   * Read raw asset bytes on demand by logical ID. Never reads if cancelled
   * beforehand, and deduplicates concurrent in-flight requests for the same ID.
   */
  async readBytes(id, request) {
    if (this.#disposed) throw new Error('AssetPack disposed');
    if (aborted(request)) throw abortError();
    if (!this.#entries.has(id)) {
      const msg = 'TIDE_ASSET_UNKNOWN ' + id;
      const rec = this.#stat(id);
      rec.requests++;
      rec.failures++;
      rec.lastError = msg;
      throw new Error(msg);
    }
    // Yield one microtask so host sync readers behave identically to Web fetch()
    // and immediate cancellation before read never touches disk or network.
    await Promise.resolve();
    if (this.#disposed) throw new Error('AssetPack disposed');
    if (aborted(request)) throw abortError();

    let pending = this.#inFlightBytes.get(id);
    if (!pending) {
      const rec = this.#stat(id);
      rec.requests++;
      pending = Promise.resolve()
        .then(() => this.#provider.read(id))
        .then((raw) => {
          const bytes =
            raw instanceof Uint8Array
              ? raw
              : raw instanceof ArrayBuffer
                ? new Uint8Array(raw)
                : null;
          if (!bytes) throw new TypeError('TIDE_ASSET_IO ' + id + ': expected Uint8Array');
          rec.bytesRead += bytes.byteLength;
          rec.lastError = null;
          return bytes;
        })
        .catch((error) => {
          rec.failures++;
          rec.lastError = String(error?.message ?? error);
          throw error;
        })
        .finally(() => {
          if (this.#inFlightBytes.get(id) === pending) this.#inFlightBytes.delete(id);
        });
      this.#inFlightBytes.set(id, pending);
    }
    const bytes = await pending;
    if (this.#disposed) throw new Error('AssetPack disposed');
    if (aborted(request)) throw abortError();
    return bytes;
  }

  /**
   * Acquire a ref-counted lease for an external decoded DataTexture.
   * Multiple regions sharing the same texture ID reuse one DataTexture instance
   * (zero duplicate reads/uploads) until the last lease is disposed.
   */
  async acquireTexture(id, request) {
    if (this.#disposed) throw new Error('AssetPack disposed');
    if (aborted(request)) throw abortError();
    let slot = this.#textures.get(id);
    if (!slot) {
      slot = {
        id,
        version: this.#entries.get(id)?.version ?? '',
        texture: null,
        leases: 0,
        waiters: 0,
        disposed: false,
        promise: null,
      };
      this.#textures.set(id, slot);
      slot.promise = (async () => {
        const bytes = await this.readBytes(id);
        const texture = await loadTexture(bytes);
        if (this.#disposed || slot.disposed) {
          texture.dispose();
          throw abortError();
        }
        slot.texture = texture;
        return texture;
      })().catch((error) => {
        if (this.#textures.get(id) === slot) this.#textures.delete(id);
        throw error;
      });
    }
    slot.waiters++;
    let texture;
    let acquired = false;
    try {
      texture = await slot.promise;
      if (this.#disposed || aborted(request)) throw abortError();
      slot.leases++;
      acquired = true;
    } finally {
      slot.waiters--;
      if (!acquired && slot.waiters === 0 && slot.leases === 0 && slot.texture) {
        slot.disposed = true;
        if (this.#textures.get(id) === slot) this.#textures.delete(id);
        slot.texture.dispose();
      }
    }
    let released = false;
    return {
      id,
      version: slot.version,
      get value() {
        if (released) throw new Error('Texture lease disposed: ' + id);
        return texture;
      },
      dispose: () => {
        if (released) return;
        released = true;
        slot.leases--;
        if (slot.leases === 0 && slot.waiters === 0) {
          slot.disposed = true;
          if (this.#textures.get(id) === slot) this.#textures.delete(id);
          texture.dispose();
        }
      },
    };
  }

  /**
   * Load an external GLB model on demand by logical ID, optionally binding
   * ref-counted shared textures and exclusive private external textures.
   */
  async loadModel(models, id, { sharedTextures = {}, privateTextures = {}, request } = {}) {
    if (this.#disposed) throw new Error('AssetPack disposed');
    if (aborted(request)) throw abortError();
    const sharedLeases = [];
    const ownedTextures = [];
    let model = null;
    try {
      const sharedBindings = [];
      for (const [slot, texId] of Object.entries(sharedTextures)) {
        const lease = await this.acquireTexture(texId, request);
        sharedLeases.push(lease);
        sharedBindings.push([slot, lease.value]);
      }
      const privateBindings = [];
      for (const [slot, texId] of Object.entries(privateTextures)) {
        const bytes = await this.readBytes(texId, request);
        const tex = await loadTexture(bytes, request);
        ownedTextures.push(tex);
        privateBindings.push([slot, tex]);
      }
      const glbBytes = await this.readBytes(id, request);
      if (this.#disposed || aborted(request)) throw abortError();
      model = await models.load(glbBytes);
      if (this.#disposed || aborted(request)) throw abortError();
      applyTextures(model.scene, [...sharedBindings, ...privateBindings]);
      this.#modelsLoaded++;
      let disposed = false;
      const entry = this.#entries.get(id);
      return {
        id,
        version: entry?.version ?? '',
        scene: model.scene,
        model,
        sharedTextureVersions: Object.fromEntries(sharedLeases.map((l) => [l.id, l.value.version])),
        sharedTextureUuids: Object.fromEntries(sharedLeases.map((l) => [l.id, l.value.uuid])),
        dispose: () => {
          if (disposed) return;
          disposed = true;
          this.#modelsDisposed++;
          // Clear external texture references from imported materials before disposing model
          // so model.dispose() only disposes private GLB resources, never shared leases.
          model.scene.traverse((node) => {
            if (!node.isMesh || !node.material) return;
            for (const mat of [node.material].flat()) {
              if (!mat) continue;
              for (const [, tex] of sharedBindings) {
                if (mat.map === tex) mat.map = null;
              }
            }
          });
          disposeAll(
            [model, ...ownedTextures, ...sharedLeases],
            'External model cleanup failed',
          );
        },
      };
    } catch (error) {
      disposeAll(
        [...(model ? [model] : []), ...ownedTextures, ...sharedLeases],
        'External model rollback failed',
        error,
      );
    }
  }

  stats() {
    const sdk = {};
    for (const [id, rec] of this.#sdkStats) sdk[id] = { ...rec };
    const residentTextures = {};
    let totalLeases = 0;
    for (const [id, slot] of this.#textures) {
      if (!slot.texture) continue;
      totalLeases += slot.leases;
      residentTextures[id] = {
        leases: slot.leases,
        uuid: slot.texture.uuid,
        version: slot.texture.version,
        contentVersion: slot.version,
      };
    }
    return {
      manifestVersion: this.#manifest.version,
      entryCount: this.#entries.size,
      host: this.#provider.hostStats() ?? sdk,
      sdk,
      textures: {
        resident: Object.keys(residentTextures).length,
        leases: totalLeases,
        items: residentTextures,
      },
      modelsLoaded: this.#modelsLoaded,
      modelsDisposed: this.#modelsDisposed,
    };
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    const toDispose = [];
    for (const slot of this.#textures.values()) {
      slot.disposed = true;
      if (slot.texture) toDispose.push(slot.texture);
    }
    this.#textures.clear();
    this.#inFlightBytes.clear();
    disposeAll(toDispose, 'AssetPack cleanup failed');
  }
}
