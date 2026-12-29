type Cell = readonly [number, number];

/** Reversible, independently owned obstacle. Dispose on permanent removal. */
export interface GridObstacle {
  readonly enabled: boolean;
  setEnabled(enabled: boolean): void;
  dispose(): void;
}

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
  /** Edit the terrain under any active obstacles. */
  setBlocked(x: number, z: number, blocked?: boolean): this;
  /** Set several cells together. An invalid cell rejects the whole batch. */
  setBlockedCells(cells: readonly Cell[], blocked?: boolean): this;
  /** Cover a nonempty snapshot of cells without overwriting terrain or other obstacles. */
  obstacle(cells: readonly Cell[], enabled?: boolean): GridObstacle;
  /** Shortest path with both endpoints, or null for blocked or unreachable cells. */
  path(from: Cell, to: Cell): [number, number][] | null;
  /** Route to a reachable cardinal neighbour of a single-cell target without opening it.
   * Runs up to four Rust A* searches. Reuse until the goal or grid revision changes. */
  pathToAdjacent(from: Cell, target: Cell): [number, number][] | null;
  dispose(): void;
}
