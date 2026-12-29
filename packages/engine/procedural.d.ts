import type { Object3D, Mesh, ColorRepresentation } from '@tide3d/three';

type Point = readonly [number, number, number];
export interface TerrainOptions {
  /** Centre in root-local coordinates. Y is the minimum elevation. */
  center?: Point;
  /** XZ dimensions, default 32 × 32. */
  size?: readonly [number, number];
  height?: number;
  /** Grid divisions per axis, 2 to 256. */
  segments?: number;
  /** Lower the edges of the patch to its minimum elevation. */
  island?: boolean;
  /** Colour at low and high elevations. */
  colors?: readonly [ColorRepresentation, ColorRepresentation];
}
export interface TerrainPatch {
  readonly mesh: Mesh;
  /** Interpolate the generated triangles. XZ must lie inside this patch. */
  heightAt(x: number, z: number): number;
}
export interface WeatherVolume {
  readonly mesh: Mesh;
  /** Absolute 60 Hz simulation tick. Seeking and resuming never advance the seed. */
  update(tick: number, active?: boolean): void;
}
/** Seeded scenery only. Own with level.own(), dispose once on level exit.
 * Authoritative weather and simulation state stay in the game world. */
export class ProceduralWorld {
  constructor(root: Object3D, options?: { seed?: number });
  terrain(options?: TerrainOptions): TerrainPatch;
  /** Ignore candidates below minimumY. Returns the number of plants placed. */
  grove(
    terrain: TerrainPatch,
    options?: {
      count?: number;
      height?: number;
      style?: 'pine' | 'cactus';
      color?: ColorRepresentation;
      minimumY?: number;
    },
  ): number;
  /** Place lit buildings on a grid. Returns the number of buildings placed. */
  district(
    terrain: TerrainPatch,
    options?: {
      rows?: number;
      columns?: number;
      height?: number;
      color?: ColorRepresentation;
      light?: ColorRepresentation;
    },
  ): number;
  /** Bottom centre and dimensions of a local weather volume. No lights or clock installed. */
  weather(options?: {
    type?: 'rain' | 'dust';
    count?: number;
    center?: Point;
    size?: Point;
    color?: ColorRepresentation;
  }): WeatherVolume;
  dispose(): void;
}
