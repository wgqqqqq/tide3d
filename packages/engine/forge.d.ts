import type {
  BufferGeometry,
  Camera,
  ColorRepresentation,
  DataTexture,
  Group,
  Material,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Side,
} from '@tide3d/three';
import type { Body, BodyOptions, Game, GamePhysics, Level } from './index.js';

export type ForgeSeed = number | string;

export const MATERIAL_PRESET_IDS: Readonly<{
  paintedSteel: 0;
  galvanizedSteel: 1;
  weatheredConcrete: 2;
  woodPlank: 3;
  rubber: 4;
  asphalt: 5;
  rock: 6;
}>;

export interface ForgeRng {
  (): number;
  readonly seed: number;
  range(min: number, max: number): number;
  int(min: number, max: number): number;
  chance(probability: number): boolean;
  pick<T>(items: readonly T[]): T;
  fork(salt: string): ForgeRng;
}

export function normalizeSeed(seed?: ForgeSeed): number;
export function hashString(input: string): number;
export function hashParams(value: unknown): string;
export function canonicalize(value: unknown): unknown;
export function createRng(seed?: ForgeSeed): ForgeRng;
export function clamp01(value: number): number;
export function tileValueNoise2D(u: number, v: number, periodX: number, periodY: number, seed: number): number;
export function tileFbm2D(
  u: number,
  v: number,
  baseFreqX: number,
  baseFreqY: number,
  octaves: number,
  seed: number,
  gain?: number,
): number;
export function tileRidged2D(
  u: number,
  v: number,
  baseFreqX: number,
  baseFreqY: number,
  octaves: number,
  seed: number,
): number;
export function tileWorley2D(u: number, v: number, cellsX: number, cellsY: number, seed: number): number;

export interface ForgeCacheOptions {
  maxTextureBytes?: number;
  maxGeometryBytes?: number;
}

export interface ForgeLease<T> {
  readonly id: string;
  readonly kind: string;
  readonly value: T;
  readonly bytes: number;
  readonly cached: boolean;
  readonly recipe: unknown;
  readonly released: boolean;
  release(): void;
}

export interface ForgeCacheSnapshot {
  readonly entries: number;
  readonly textures: number;
  readonly geometries: number;
  readonly materials: number;
  readonly textureBytes: number;
  readonly materialBytes: number;
  readonly geometryBytes: number;
  readonly totalBytes: number;
  readonly hits: number;
  readonly misses: number;
  readonly hitRate: number;
  readonly activeLeases: number;
  readonly evictions: number;
}

export interface ForgeBakeManifest {
  readonly format: 'tide3d-forge-bake-manifest';
  readonly version: 1;
  readonly entries: ReadonlyArray<{
    readonly id: string;
    readonly kind: string;
    readonly bytes: number;
    readonly refs: number;
    readonly recipe: unknown;
  }>;
}

export class ForgeCache {
  constructor(options?: ForgeCacheOptions);
  readonly disposed: boolean;
  readonly bakedCount: number;
  key(kind: string, params: unknown): string;
  acquire<T>(
    kind: string,
    keyOrParams: unknown,
    create: () => T,
    options?: { bytes?: number; dispose?: () => void; recipe?: unknown },
  ): ForgeLease<T>;
  registerBakedPackets(entries: ReadonlyArray<BakedArchiveEntry>): number;
  getBakedPacket(key: string | null | undefined): BakedArchiveEntry | null;
  prune(): number;
  snapshot(): ForgeCacheSnapshot;
  exportBakeManifest(): ForgeBakeManifest;
  clear(): void;
  dispose(): void;
}

export interface BakedArchiveEntry {
  readonly key: string;
  readonly preset: number;
  readonly resolution: number;
  readonly seed: number;
  readonly packet: Uint8Array;
}

export interface DecodedBakedArchive {
  readonly format: 'TFORGE1' | 'TFORGE2';
  readonly version: number;
  readonly codec: 'rgba8' | 'bc7';
  readonly entries: readonly BakedArchiveEntry[];
}

export function compressMaterialPacketBc7(rgbaPacket: Uint8Array, resolution: number): Uint8Array;
export function decompressMaterialPacketBc7(bc7Packet: Uint8Array, resolution: number): Uint8Array;
export function encodeKtx2Bc7(
  rgba: Uint8Array,
  width: number,
  height: number,
  options?: { srgb?: boolean },
): Uint8Array;
export function decodeKtx2Bc7(ktx2Bytes: Uint8Array | ArrayBuffer): Uint8Array;
export function encodeBakedArchive(
  entries: ReadonlyArray<BakedArchiveEntry>,
  options?: { codec?: 'rgba8' | 'bc7' },
): Uint8Array;
export function decodeBakedArchive(bytes: Uint8Array | ArrayBuffer): DecodedBakedArchive;
export function bakeManifestToArchive(
  manifest: ForgeBakeManifest,
  options?: { backend?: 'auto' | 'rust' | 'js'; codec?: 'rgba8' | 'bc7' },
): Uint8Array;
export function loadBakedArchive(
  cache: ForgeCache,
  bytes: Uint8Array | ArrayBuffer,
): {
  format: 'TFORGE1' | 'TFORGE2';
  version: number;
  codec: 'rgba8' | 'bc7';
  count: number;
  bytes: number;
};

export interface ForgeCellStream {
  update(x: number, z: number): unknown;
  whenIdle(): Promise<void>;
  snapshot(): Record<string, unknown> & {
    activeCells: number;
    activeLeases: number;
    loadedChunks: number;
    loadedBytes: number;
    retiredCells: number;
  };
  dispose(): void;
}

export function bakeCellArchives<T extends { key: string }>(
  cells: readonly T[],
  buildCell: (cell: T, cache: ForgeCache) => { dispose?: () => void } | void,
  options?: { codec?: 'rgba8' | 'bc7'; backend?: 'auto' | 'rust' | 'js' },
): Map<string, Uint8Array>;

export function streamForgeCells<T>(options: {
  cellSize: number;
  nearRadius: number;
  farRadius?: number;
  budgetBytes?: number;
  concurrency?: number;
  items: readonly T[];
  fetchArchive: (
    cell: import('./partition.js').PartitionCell<T>,
    ctx: { signal?: AbortSignal },
  ) => Promise<Uint8Array | null | undefined> | Uint8Array | null | undefined;
  mountCell: (
    cell: import('./partition.js').PartitionCell<T>,
    cache: ForgeCache,
    archiveInfo: ReturnType<typeof loadBakedArchive> | null,
  ) => { dispose?: () => void } | void;
  bytesPerCell?: number | ((cell: import('./partition.js').PartitionCell<T>) => number);
  onError?: (error: unknown) => void;
}): ForgeCellStream;

export function createForgeCache(options?: ForgeCacheOptions): ForgeCache;
export const defaultForgeCache: ForgeCache;
export function geometryByteSize(geometry: BufferGeometry): number;
export function textureByteSize(texture: DataTexture): number;

export interface CorrugateOptions {
  spacing?: number;
  depth?: number;
  ridgeRatio?: number;
  slopeRatio?: number;
  margin?: number;
  bothSides?: boolean;
}

export interface GeometryBuildOptions {
  cache?: ForgeCache | null;
  key?: string | null;
}

export class GeometryBuilder {
  bevel(size: number): this;
  corrugate(options?: CorrugateOptions): this;
  translate(x: number, y: number, z: number): this;
  rotateX(radians: number): this;
  rotateY(radians: number): this;
  rotateZ(radians: number): this;
  scale(x: number, y?: number, z?: number): this;
  uvScale(u: number, v?: number): this;
  uvOffset(u: number, v: number): this;
  boxProjectUV(tileMeters?: number): this;
  merge(other: GeometryBuilder | BufferGeometry): this;
  union(other: GeometryBuilder | BufferGeometry): this;
  subtract(other: GeometryBuilder | BufferGeometry): this;
  intersect(other: GeometryBuilder | BufferGeometry): this;
  simplify(options?: { ratio?: number; targetTriangles?: number }): this;
  recipe(): Record<string, unknown>;
  build(options?: GeometryBuildOptions): BufferGeometry;
}

export interface GeometryApi {
  box(width: number, height: number, depth: number): GeometryBuilder;
  panel(width: number, height: number, thickness?: number): GeometryBuilder;
  cylinder(
    radiusTop: number,
    radiusBottom: number,
    height: number,
    radialSegments?: number,
    openEnded?: boolean,
  ): GeometryBuilder;
  extrudeProfile(
    points2D: ReadonlyArray<readonly [number, number]>,
    length: number,
    options?: { capStart?: boolean; capEnd?: boolean },
  ): GeometryBuilder;
  empty(): GeometryBuilder;
  merge(geometries: ReadonlyArray<BufferGeometry | GeometryBuilder | null | undefined>): BufferGeometry;
  csg(
    op: 'union' | 'subtract' | 'intersect',
    a: GeometryBuilder | BufferGeometry,
    b: GeometryBuilder | BufferGeometry,
  ): BufferGeometry;
  simplify(
    geometry: GeometryBuilder | BufferGeometry,
    options?: { ratio?: number; targetTriangles?: number },
  ): BufferGeometry;
  boundingSize(geometry: BufferGeometry): [number, number, number];
  triangleCount(geometry: BufferGeometry): number;
  release(geometry: BufferGeometry | null | undefined): void;
}

export const Geometry: GeometryApi;

export interface BakedPbrMaps {
  readonly size: number;
  readonly backend?: 'rust' | 'js';
  readonly baseColor: Uint8Array;
  readonly normal: Uint8Array;
  readonly orm: Uint8Array;
  readonly coat: Uint8Array;
  readonly mask?: Uint8Array;
  readonly height?: Float32Array;
}

export interface ForgeMaterialCommonOptions {
  resolution?: number;
  seed?: ForgeSeed;
  repeat?: readonly [number, number];
  physical?: boolean;
  normalScale?: number;
  aoIntensity?: number;
  side?: Side;
  backend?: 'auto' | 'rust' | 'js';
  cache?: ForgeCache | null;
}

export interface PaintedSteelOptions extends ForgeMaterialCommonOptions {
  color?: ColorRepresentation;
  paintThickness?: number;
  scratches?: number;
  edgeWear?: number;
  rust?: number;
  rustStreaks?: number;
  dust?: number;
  wetness?: number;
  ribEdges?: boolean;
}

export interface GalvanizedSteelOptions extends ForgeMaterialCommonOptions {
  color?: ColorRepresentation;
  wear?: number;
  rust?: number;
  wetness?: number;
}

export interface WeatheredConcreteOptions extends ForgeMaterialCommonOptions {
  color?: ColorRepresentation;
  cracks?: number;
  grime?: number;
  wetness?: number;
}

export interface WoodPlankOptions extends ForgeMaterialCommonOptions {
  color?: ColorRepresentation;
  wear?: number;
  wetness?: number;
  planks?: number;
}

export interface RubberOptions extends ForgeMaterialCommonOptions {
  color?: ColorRepresentation;
  wear?: number;
  dust?: number;
}

export interface AsphaltOptions extends ForgeMaterialCommonOptions {
  color?: ColorRepresentation;
  wear?: number;
  cracks?: number;
  wetness?: number;
}

export interface RockOptions extends ForgeMaterialCommonOptions {
  color?: ColorRepresentation;
  moss?: number;
  wetness?: number;
}

export type ForgeMaterialPreset =
  | 'paintedSteel'
  | 'galvanizedSteel'
  | 'weatheredConcrete'
  | 'woodPlank'
  | 'rubber'
  | 'asphalt'
  | 'rock';

export interface MaterialsApi {
  paintedSteel(options?: PaintedSteelOptions): MeshStandardMaterial | MeshPhysicalMaterial;
  galvanizedSteel(options?: GalvanizedSteelOptions): MeshStandardMaterial | MeshPhysicalMaterial;
  weatheredConcrete(options?: WeatheredConcreteOptions): MeshStandardMaterial | MeshPhysicalMaterial;
  woodPlank(options?: WoodPlankOptions): MeshStandardMaterial | MeshPhysicalMaterial;
  rubber(options?: RubberOptions): MeshStandardMaterial | MeshPhysicalMaterial;
  asphalt(options?: AsphaltOptions): MeshStandardMaterial | MeshPhysicalMaterial;
  rock(options?: RockOptions): MeshStandardMaterial | MeshPhysicalMaterial;
  bakeMaps(preset: ForgeMaterialPreset, options?: Record<string, unknown>): BakedPbrMaps;
  release(material: Material | null | undefined): void;
}

export const Materials: MaterialsApi;

export function bakePaintedSteelMaps(options?: PaintedSteelOptions): BakedPbrMaps;
export function bakeGalvanizedSteelMaps(options?: GalvanizedSteelOptions): BakedPbrMaps;
export function bakeWeatheredConcreteMaps(options?: WeatheredConcreteOptions): BakedPbrMaps;
export function bakeWoodPlankMaps(options?: WoodPlankOptions): BakedPbrMaps;
export function bakeRubberMaps(options?: RubberOptions): BakedPbrMaps;
export function bakeAsphaltMaps(options?: AsphaltOptions): BakedPbrMaps;
export function bakeRockMaps(options?: RockOptions): BakedPbrMaps;

export interface SideDecalOptions {
  logo?: string;
  serial?: string;
  isoCode?: string;
  color?: ColorRepresentation;
  accentColor?: ColorRepresentation;
  wear?: number;
  rust?: number;
  seed?: ForgeSeed;
  width?: number;
  height?: number;
  cache?: ForgeCache | null;
}

export interface DoorSpecsDecalOptions {
  serial?: string;
  isoCode?: string;
  maxGross?: string;
  tare?: string;
  color?: ColorRepresentation;
  warningColor?: ColorRepresentation;
  wear?: number;
  rust?: number;
  seed?: ForgeSeed;
  width?: number;
  height?: number;
  cache?: ForgeCache | null;
}

export interface DecalAtlasOptions {
  entries: ReadonlyArray<SideDecalOptions>;
  tileWidth?: number;
  tileHeight?: number;
  columns?: number;
  wear?: number;
  rust?: number;
  seed?: ForgeSeed;
}

export class DecalAtlas {
  constructor(options: DecalAtlasOptions);
  readonly texture: DataTexture;
  readonly material: MeshStandardMaterial;
  readonly count: number;
  readonly width: number;
  readonly height: number;
  readonly textureBytes: number;
  uvRect(index: number): [number, number, number, number];
  dispose(): void;
}

export interface DecalsApi {
  sideStencil(options?: SideDecalOptions): MeshStandardMaterial;
  doorSpecs(options?: DoorSpecsDecalOptions): MeshStandardMaterial;
  atlas(options: DecalAtlasOptions): DecalAtlas;
}

export const Decals: DecalsApi;
export function createSideDecalMaterial(options?: SideDecalOptions): MeshStandardMaterial;
export function createDoorSpecsDecalMaterial(options?: DoorSpecsDecalOptions): MeshStandardMaterial;

export interface PartsApi {
  steelBeam(options?: {
    length?: number;
    width?: number;
    height?: number;
    flangeThickness?: number;
    webThickness?: number;
    profile?: 'I' | 'H' | 'C';
    material?: Material | null;
    cache?: ForgeCache | null;
    seed?: ForgeSeed;
  }): Mesh;
  bolt(options?: {
    diameter?: number;
    length?: number;
    material?: Material | null;
    cache?: ForgeCache | null;
    seed?: ForgeSeed;
  }): Mesh;
  pipe(options?: {
    radius?: number;
    length?: number;
    flanges?: boolean;
    radialSegments?: number;
    material?: Material | null;
    cache?: ForgeCache | null;
    seed?: ForgeSeed;
  }): Mesh;
  cornerCasting(options?: {
    width?: number;
    height?: number;
    depth?: number;
    material?: Material | null;
    recessMaterial?: Material | null;
    cache?: ForgeCache | null;
    seed?: ForgeSeed;
  }): Group;
  hinge(options?: {
    size?: number;
    pinRadius?: number;
    material?: Material | null;
    cache?: ForgeCache | null;
    seed?: ForgeSeed;
  }): Mesh;
  lockingBar(options?: {
    height?: number;
    rodRadius?: number;
    handleLength?: number;
    material?: Material | null;
    cache?: ForgeCache | null;
    seed?: ForgeSeed;
  }): Group;
  hydraulicCylinder(options?: {
    radius?: number;
    stroke?: number;
    extension?: number;
    material?: Material | null;
    rodMaterial?: Material | null;
    cache?: ForgeCache | null;
    seed?: ForgeSeed;
  }): Group;
}

export const Parts: PartsApi;

export interface ContainerOptions {
  length?: number;
  width?: number;
  height?: number;
  color?: ColorRepresentation;
  accentColor?: ColorRepresentation;
  rust?: number;
  wear?: number;
  scratches?: number;
  rustStreaks?: number;
  dust?: number;
  wetness?: number;
  logo?: string;
  serial?: string;
  isoCode?: string;
  doors?: 'interactive' | 'closed' | 'open';
  collider?: 'auto' | 'none';
  lod?: 'auto' | 'high' | 'medium' | 'low';
  resolution?: number;
  seed?: ForgeSeed;
  cache?: ForgeCache | null;
}

export interface ContainerColliderSpec {
  readonly type: 'static';
  readonly collider: 'box';
  readonly size: readonly [number, number, number];
  readonly centerOffset: readonly [number, number, number];
}

export interface ContainerAsset {
  readonly root: Group;
  readonly kind: 'container';
  readonly dimensions: Readonly<{ length: number; width: number; height: number }>;
  readonly collider: ContainerColliderSpec | null;
  readonly doors: Readonly<{ left: Group; right: Group }>;
  readonly materials: Readonly<{
    paint: MeshStandardMaterial | MeshPhysicalMaterial;
    frame: MeshStandardMaterial | MeshPhysicalMaterial;
    hardware: MeshStandardMaterial | MeshPhysicalMaterial;
    casting: MeshStandardMaterial | MeshPhysicalMaterial;
    wood: MeshStandardMaterial | MeshPhysicalMaterial;
    rubber: MeshStandardMaterial | MeshPhysicalMaterial;
    sideDecal: MeshStandardMaterial | null;
    doorDecal: MeshStandardMaterial | null;
  }>;
  readonly lod: 0 | 1 | 2;
  readonly doorsOpen: boolean;
  readonly doorAngles: [number, number];
  readonly disposed: boolean;
  readonly stats: Readonly<{
    lodTriangles: readonly [number, number, number];
    readonly activeTriangles: number;
    textureCount: number;
    textureBytes: number;
  }>;
  readonly bakeRecipe: Readonly<{
    kind: 'container';
    version: 1;
    params: Record<string, unknown>;
  }>;
  setLod(tier: 0 | 1 | 2): this;
  updateLod(
    camera: Camera,
    options?: { mediumDistance?: number; lowDistance?: number; hysteresis?: number },
  ): 0 | 1 | 2;
  openDoors(leftRad?: number, rightRad?: number): this;
  closeDoors(): this;
  toggleDoors(): this;
  setDoorAngle(leftRad: number, rightRad?: number): this;
  update(dt?: number): boolean;
  attachPhysics(
    owner: Game<'physics'> | Level<'physics'> | GamePhysics,
    options?: Partial<BodyOptions>,
  ): Body | null;
  dispose(): void;
}

export interface ContainerYardOptions {
  count?: number;
  seed?: ForgeSeed;
  length?: number;
  width?: number;
  height?: number;
  maxStack?: number;
  rowsPerBay?: number;
  aisleX?: number;
  aisleZ?: number;
  blockGapZ?: number;
  palette?: readonly ColorRepresentation[];
  rust?: number;
  wear?: number;
  wetness?: number;
  resolution?: number;
  decals?: boolean;
  interactiveCount?: number;
  lod?: 'near' | 'far';
  cache?: ForgeCache | null;
}

export interface ContainerYardPlacement {
  readonly index: number;
  readonly bay: number;
  readonly row: number;
  readonly tier: number;
  readonly position: [number, number, number];
  readonly rotationY: number;
  readonly paletteIndex: number;
  readonly color: ColorRepresentation;
  readonly logo: string;
  readonly serial: string;
  readonly tint: number;
  readonly interactive: boolean;
}

export interface ContainerYardAsset {
  readonly root: Group;
  readonly kind: 'containerYard';
  readonly count: number;
  readonly interactive: readonly ContainerAsset[];
  readonly instances: readonly ContainerYardPlacement[];
  readonly lod: 'near' | 'far';
  readonly disposed: boolean;
  readonly stats: Readonly<{
    count: number;
    instancedCount: number;
    interactiveCount: number;
    paletteVariants: number;
    drawBatches: number;
    uniqueTextures: number;
    totalTextureBytes: number;
    naiveTextureBytes: number;
    memorySavingsRatio: number;
    nearTriangles: number;
    farTriangles: number;
  }>;
  setLod(tier: 'near' | 'far'): void;
  update(dt?: number): boolean;
  dispose(): void;
}

export interface CraneOptions {
  height?: number;
  span?: number;
  boomLength?: number;
  backreach?: number;
  color?: ColorRepresentation;
  accentColor?: ColorRepresentation;
  rust?: number;
  wear?: number;
  wetness?: number;
  resolution?: number;
  seed?: ForgeSeed;
  cache?: ForgeCache | null;
}

export interface CraneAsset {
  readonly root: Group;
  readonly kind: 'crane';
  readonly parts: Readonly<{ rig: Group; trolley: Group; spreader: Group }>;
  readonly angleDegrees: number;
  readonly trolley: number;
  readonly hoist: number;
  readonly powered: boolean;
  readonly disposed: boolean;
  rotateTo(degrees: number, options?: { immediate?: boolean }): this;
  setTrolley(t: number, options?: { immediate?: boolean }): this;
  setHoist(h: number, options?: { immediate?: boolean }): this;
  setPower(on: boolean): this;
  update(dt?: number): boolean;
  attachPhysics(
    owner: Game<'physics'> | Level<'physics'> | GamePhysics,
    options?: Partial<BodyOptions>,
  ): Body | null;
  dispose(): void;
}

export interface WarehouseOptions {
  width?: number;
  depth?: number;
  height?: number;
  bays?: number;
  color?: ColorRepresentation;
  roofColor?: ColorRepresentation;
  accentColor?: ColorRepresentation;
  label?: string;
  code?: string;
  rust?: number;
  wear?: number;
  wetness?: number;
  resolution?: number;
  seed?: ForgeSeed;
  cache?: ForgeCache | null;
}

export interface WarehouseAsset {
  readonly root: Group;
  readonly kind: 'warehouse';
  readonly dimensions: Readonly<{ width: number; depth: number; height: number }>;
  readonly powered: boolean;
  readonly bayOpen: number;
  readonly disposed: boolean;
  setPower(on: boolean): this;
  openBays(): this;
  closeBays(): this;
  setBayOpen(ratio: number): this;
  update(dt?: number): boolean;
  attachPhysics(
    owner: Game<'physics'> | Level<'physics'> | GamePhysics,
    options?: Partial<BodyOptions>,
  ): Body | null;
  dispose(): void;
}

export interface FreighterOptions {
  length?: number;
  beam?: number;
  hullColor?: ColorRepresentation;
  waterlineColor?: ColorRepresentation;
  bridgeColor?: ColorRepresentation;
  rust?: number;
  wear?: number;
  wetness?: number;
  cargoRows?: number;
  cargoBays?: number;
  cargoTiers?: number;
  resolution?: number;
  seed?: ForgeSeed;
  cache?: ForgeCache | null;
}

export interface FreighterAsset {
  readonly root: Group;
  readonly kind: 'freighter';
  readonly cargoCount: number;
  readonly capacity: number;
  readonly powered: boolean;
  readonly disposed: boolean;
  setPower(on: boolean): this;
  update(timeSeconds?: number): void;
  dispose(): void;
}

export interface HarborOptions {
  seed?: ForgeSeed;
  warehouses?: number;
  cranes?: number;
  containers?: number;
  freighters?: number;
  weathering?: number;
  wetness?: number;
  resolution?: number;
  cache?: ForgeCache | null;
}

export interface HarborAsset {
  readonly root: Group;
  readonly kind: 'harbor';
  readonly cranes: readonly CraneAsset[];
  readonly warehouses: readonly WarehouseAsset[];
  readonly freighters: readonly FreighterAsset[];
  readonly yard: ContainerYardAsset | null;
  readonly containers: readonly ContainerAsset[];
  readonly disposed: boolean;
  readonly stats: Readonly<{
    cranes: number;
    warehouses: number;
    freighters: number;
    containers: number;
    freighterCargo: number;
    yardTextureBytes: number;
  }>;
  update(dt?: number, timeSeconds?: number): void;
  dispose(): void;
}

export interface RoadOptions {
  length?: number;
  width?: number;
  sidewalkWidth?: number;
  crosswalks?: boolean;
  wetness?: number;
  wear?: number;
  resolution?: number;
  seed?: ForgeSeed;
  cache?: ForgeCache | null;
}

export interface RoadAsset {
  readonly root: Group;
  readonly kind: 'road';
  readonly dimensions: Readonly<{ length: number; width: number; sidewalkWidth: number }>;
  readonly disposed: boolean;
  dispose(): void;
}

export interface StreetLightOptions {
  height?: number;
  armLength?: number;
  doubleArm?: boolean;
  powered?: boolean;
  wetness?: number;
  seed?: ForgeSeed;
  cache?: ForgeCache | null;
}

export interface StreetLightAsset {
  readonly root: Group;
  readonly kind: 'streetLight';
  readonly powered: boolean;
  readonly disposed: boolean;
  setPower(on: boolean): void;
  dispose(): void;
}

export interface BuildingOptions {
  width?: number;
  depth?: number;
  floors?: number;
  floorHeight?: number;
  style?: 'office' | 'residential' | 'port-hq';
  color?: ColorRepresentation;
  accentColor?: ColorRepresentation;
  litRatio?: number;
  wetness?: number;
  resolution?: number;
  seed?: ForgeSeed;
  cache?: ForgeCache | null;
}

export interface BuildingAsset {
  readonly root: Group;
  readonly kind: 'building';
  readonly style: 'office' | 'residential' | 'port-hq';
  readonly dimensions: Readonly<{ width: number; depth: number; height: number }>;
  readonly powered: boolean;
  readonly disposed: boolean;
  setPower(on: boolean): this;
  attachPhysics(
    owner: Game<'physics'> | Level<'physics'> | GamePhysics,
    options?: Partial<BodyOptions>,
  ): Body | null;
  dispose(): void;
}

export interface TreeOptions {
  style?: 'pine' | 'broadleaf';
  height?: number;
  foliageColor?: ColorRepresentation;
  barkColor?: ColorRepresentation;
  wetness?: number;
  seed?: ForgeSeed;
  cache?: ForgeCache | null;
}

export interface TreeAsset {
  readonly root: Group;
  readonly kind: 'tree';
  readonly style: 'pine' | 'broadleaf';
  readonly height: number;
  readonly disposed: boolean;
  dispose(): void;
}

export interface GroveOptions {
  count?: number;
  style?: 'pine' | 'broadleaf';
  area?: readonly [number, number];
  height?: number;
  foliageColor?: ColorRepresentation;
  wetness?: number;
  seed?: ForgeSeed;
  cache?: ForgeCache | null;
}

export interface GroveAsset {
  readonly root: Group;
  readonly kind: 'grove';
  readonly count: number;
  readonly disposed: boolean;
  dispose(): void;
}

export interface RockOptionsAsset {
  radius?: number;
  squashY?: number;
  moss?: number;
  wetness?: number;
  resolution?: number;
  seed?: ForgeSeed;
  cache?: ForgeCache | null;
}

export interface RockAsset {
  readonly root: Mesh;
  readonly kind: 'rock';
  readonly disposed: boolean;
  dispose(): void;
}

export interface OceanOptions {
  width?: number;
  depth?: number;
  segmentsX?: number;
  segmentsZ?: number;
  color?: ColorRepresentation;
  waveHeight?: number;
  seed?: ForgeSeed;
}

export interface OceanAsset {
  readonly root: Mesh;
  readonly kind: 'ocean';
  readonly disposed: boolean;
  update(timeSeconds?: number): void;
  dispose(): void;
}

export interface DistrictOptions {
  seed?: ForgeSeed;
  containers?: number;
  cranes?: number;
  warehouses?: number;
  buildings?: number;
  trees?: number;
  rocks?: number;
  weathering?: number;
  wetness?: number;
  resolution?: number;
  cache?: ForgeCache | null;
}

export interface DistrictAsset {
  readonly root: Group;
  readonly kind: 'district';
  readonly ocean: OceanAsset;
  readonly cranes: readonly CraneAsset[];
  readonly freighter: FreighterAsset;
  readonly yard: ContainerYardAsset | null;
  readonly warehouses: readonly WarehouseAsset[];
  readonly roads: readonly RoadAsset[];
  readonly streetLights: readonly StreetLightAsset[];
  readonly buildings: readonly BuildingAsset[];
  readonly grove: GroveAsset;
  readonly rocks: readonly RockAsset[];
  readonly disposed: boolean;
  readonly stats: Readonly<{
    cranes: number;
    warehouses: number;
    buildings: number;
    streetLights: number;
    containers: number;
    trees: number;
    rocks: number;
  }>;
  setPower(on: boolean): void;
  update(dt?: number, timeSeconds?: number): void;
  dispose(): void;
}

export interface AssetsApi {
  container(options?: ContainerOptions): ContainerAsset;
  containerYard(options?: ContainerYardOptions): ContainerYardAsset;
  crane(options?: CraneOptions): CraneAsset;
  warehouse(options?: WarehouseOptions): WarehouseAsset;
  freighter(options?: FreighterOptions): FreighterAsset;
  harbor(options?: HarborOptions): HarborAsset;
  road(options?: RoadOptions): RoadAsset;
  streetLight(options?: StreetLightOptions): StreetLightAsset;
  building(options?: BuildingOptions): BuildingAsset;
  district(options?: DistrictOptions): DistrictAsset;
  tree(options?: TreeOptions): TreeAsset;
  grove(options?: GroveOptions): GroveAsset;
  rock(options?: RockOptionsAsset): RockAsset;
  ocean(options?: OceanOptions): OceanAsset;
}

export const Assets: AssetsApi;
export function createContainer(options?: ContainerOptions): ContainerAsset;
export function createContainerYard(options?: ContainerYardOptions): ContainerYardAsset;
export function createCrane(options?: CraneOptions): CraneAsset;
export function createWarehouse(options?: WarehouseOptions): WarehouseAsset;
export function createFreighter(options?: FreighterOptions): FreighterAsset;
export function createHarbor(options?: HarborOptions): HarborAsset;
export function createRoad(options?: RoadOptions): RoadAsset;
export function createStreetLight(options?: StreetLightOptions): StreetLightAsset;
export function createBuilding(options?: BuildingOptions): BuildingAsset;
export function createDistrict(options?: DistrictOptions): DistrictAsset;
export function createTree(options?: TreeOptions): TreeAsset;
export function createGrove(options?: GroveOptions): GroveAsset;
export function createRock(options?: RockOptionsAsset): RockAsset;
export function createOcean(options?: OceanOptions): OceanAsset;
