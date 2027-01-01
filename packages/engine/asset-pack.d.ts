import type { DataTexture, Group } from '@tide3d/three';
import type { Models } from './models.js';
import type { PartitionRequest } from './partition-stream.js';

export type LoadedModel = Awaited<ReturnType<Models['load']>>;

export interface AssetPackEntry {
  readonly id: string;
  readonly path: string;
  readonly version: string;
  readonly bytes: number;
  readonly kind: string;
  readonly deps: readonly string[];
}

export interface AssetPackManifest {
  readonly version: 1;
  readonly entries: readonly AssetPackEntry[];
}

export interface AssetPackRecord {
  requests: number;
  bytesRead: number;
  failures: number;
  lastError: string | null;
}

export interface AssetPackProvider {
  manifestJson?(): string;
  statsJson?(): string;
  manifest?: AssetPackManifest;
  stats?(): Record<string, AssetPackRecord>;
  read(id: string): Uint8Array | ArrayBuffer | Promise<Uint8Array | ArrayBuffer>;
}

export interface AssetPackTextureLease {
  readonly id: string;
  readonly version: string;
  readonly value: DataTexture;
  dispose(): void;
}

export interface AssetPackModelHandle {
  readonly id: string;
  readonly version: string;
  readonly scene: Group;
  readonly model: LoadedModel;
  readonly sharedTextureVersions: Readonly<Record<string, number>>;
  readonly sharedTextureUuids: Readonly<Record<string, string>>;
  dispose(): void;
}

export interface AssetPackStats {
  manifestVersion: 1;
  entryCount: number;
  host: Record<string, AssetPackRecord>;
  sdk: Record<string, AssetPackRecord>;
  textures: {
    resident: number;
    leases: number;
    items: Record<
      string,
      { leases: number; uuid: string; version: number; contentVersion: string }
    >;
  };
  modelsLoaded: number;
  modelsDisposed: number;
}

export class AssetPack {
  constructor(provider: AssetPackProvider);
  readonly manifest: AssetPackManifest;
  has(id: string): boolean;
  entry(id: string): AssetPackEntry | undefined;
  readBytes(id: string, request?: PartitionRequest): Promise<Uint8Array>;
  acquireTexture(id: string, request?: PartitionRequest): Promise<AssetPackTextureLease>;
  loadModel(
    models: Models,
    id: string,
    options?: {
      sharedTextures?: Record<string, string>;
      privateTextures?: Record<string, string>;
      request?: PartitionRequest;
    },
  ): Promise<AssetPackModelHandle>;
  stats(): AssetPackStats;
  dispose(): void;
}

export function openAssetPack(provider?: AssetPackProvider): AssetPack | null;
