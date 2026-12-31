// P5 WorldPartition Cell-Based Streaming for `.tfb` (`TFORGE1`/`TFORGE2` BC7) Baked Chunks.
// Integrates directly with @tide3d/engine's Rust-backed `streamPartition` scheduler.
import { streamPartition } from '../partition-stream.js';
import { bakeManifestToArchive, loadBakedArchive } from './bake.js';
import { createForgeCache } from './cache.js';

/**
 * Pre-bake a collection of world cells into per-cell `.tfb` (`TFORGE2` BC7 or `TFORGE1`)
 * binary chunks ready for `streamForgeCells`.
 */
export function bakeCellArchives(cells, buildCell, { codec = 'bc7', backend = 'auto' } = {}) {
  const chunks = new Map();
  for (const cell of cells) {
    const tempCache = createForgeCache();
    const built = buildCell(cell, tempCache);
    const manifest = tempCache.exportBakeManifest();
    const bytes = bakeManifestToArchive(manifest, { codec, backend });
    chunks.set(cell.key, bytes);
    built?.dispose?.();
    tempCache.dispose();
  }
  return chunks;
}

/**
 * Stream per-cell `.tfb` baked Forge chunks driven by Tide3D's `WorldPartition` / `streamPartition`.
 * When a cell enters near/far range, its `.tfb` chunk is fetched asynchronously, hydrated into a
 * cell-scoped `ForgeCache` (zero runtime PBR synthesis), mounted, and completely evicted on exit.
 */
export function streamForgeCells({
  cellSize,
  nearRadius = 1,
  farRadius = Math.max(1, nearRadius),
  budgetBytes,
  concurrency = 2,
  items,
  fetchArchive,
  mountCell,
  bytesPerCell,
  onError,
}) {
  if (typeof fetchArchive !== 'function' || typeof mountCell !== 'function')
    throw TypeError('streamForgeCells requires fetchArchive and mountCell callbacks');

  let loadedChunks = 0;
  let loadedBytes = 0;
  let retiredCells = 0;
  const activeCaches = new Map();

  const partition = streamPartition({
    cellSize,
    near: nearRadius,
    far: farRadius,
    concurrency,
    budgetBytes,
    items,
    bytes: bytesPerCell ?? ((cell) => (cell.detail === 'near' ? 4 * 1024 * 1024 : 512 * 1024)),
    onError,
    async load(cell, { signal }) {
      const archiveBytes = await fetchArchive(cell, { signal });
      if (signal?.aborted) return null;
      const cellCache = createForgeCache();
      let archiveInfo = null;
      if (archiveBytes) {
        archiveInfo = loadBakedArchive(cellCache, archiveBytes);
        loadedChunks++;
        loadedBytes += archiveBytes.byteLength;
      }
      return {
        cellCache,
        archiveInfo,
        dispose() {
          cellCache.dispose();
        },
      };
    },
    mount(cell, prepared) {
      if (!prepared) return { dispose() {} };
      const { cellCache, archiveInfo } = prepared;
      activeCaches.set(cell.key, cellCache);
      const mounted = mountCell(cell, cellCache, archiveInfo);
      return {
        dispose() {
          activeCaches.delete(cell.key);
          retiredCells++;
          try {
            mounted?.dispose?.();
          } finally {
            cellCache.dispose();
          }
        },
      };
    },
  });

  return {
    update(xOrPoint, z) {
      const point = typeof xOrPoint === 'number' ? [xOrPoint, z] : xOrPoint;
      return partition.update(point);
    },
    whenIdle() {
      return partition.settled();
    },
    settled() {
      return partition.settled();
    },
    snapshot() {
      let activeLeases = 0;
      for (const c of activeCaches.values()) activeLeases += c.snapshot().activeLeases;
      return {
        ...partition.stats,
        activeCells: activeCaches.size,
        activeLeases,
        loadedChunks,
        loadedBytes,
        retiredCells,
      };
    },
    dispose() {
      partition.dispose();
      for (const c of activeCaches.values()) c.dispose();
      activeCaches.clear();
    },
  };
}
