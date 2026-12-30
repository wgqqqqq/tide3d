import type { DataTexture } from '@tide3d/three';
import type { PartitionRequest } from './partition-stream.js';

/** Decode a bundled PNG, JPEG or WebP into an owned sRGB texture off the game thread. */
export function loadTexture(
  source: Uint8Array | ArrayBuffer,
  request?: PartitionRequest,
): Promise<DataTexture>;

/** Queue occupancy and cumulative worker results for this SDK instance. */
export function textureDecodeStats(): {
  backend: 'rust' | 'worker';
  running: number;
  queued: number;
  peak: number;
  /** Compressed bytes charged to queued and running requests. */
  pendingBytes: number;
  completed: number;
  cancelled: number;
  failed: number;
  /** Cumulative RGBA bytes published to textures. */
  decodedBytes: number;
  /** Sum of worker elapsed times, excluding frame scheduling and uploads. */
  decodeMs: number;
};
