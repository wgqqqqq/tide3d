type Cell = readonly [number, number];

/** Four-way Rust A* on integer [x,z] cells. World-to-cell mapping is up to the game. */
export class NavGrid {
  /** Starts fully walkable. Use level.own(new NavGrid(w, h)) for level-local grids.
   * Up to 1,048,576 cells per grid. Invalid dimensions and out-of-range cells throw. */
  constructor(width: number, height: number);
  readonly width: number;
  readonly height: number;
  /** Changes once per edit that modifies walkability. Replan when it changes. */
  readonly revision: number;
  isBlocked(x: number, z: number): boolean;
  setBlocked(x: number, z: number, blocked?: boolean): this;
  /** Set several cells together. An invalid cell rejects the whole batch. */
  setBlockedCells(cells: readonly Cell[], blocked?: boolean): this;
  /** Shortest path with both endpoints, or null for blocked or unreachable cells. */
  path(from: Cell, to: Cell): [number, number][] | null;
  dispose(): void;
}
