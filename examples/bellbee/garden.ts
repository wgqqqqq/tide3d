// A flower grows in open water. Only leaves (including the start) support the bee.
const ponds = [
  {
    name: 'COVE',
    rings: 2,
    map: [
      '  ...  ',
      ' b. .b ',
      'bS. ..b',
      ' b. .b ',
      '  ...  ',
    ],
  },
  {
    name: 'TANGLE',
    rings: 3,
    map: [
      '   ....',
      ' b...b.',
      'bSo.o..',
      ' ..b.. ',
      '  ...  ',
    ],
  },
  {
    name: 'CROWN',
    rings: 4,
    map: [
      '.......',
      'bSo.o.b',
      '...o...',
      '..b.b..',
      ' ..... ',
    ],
  },
];

export const directions = {
  left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1],
} as const;

export type Direction = keyof typeof directions;
export type Phase = 'playing' | 'cleared' | 'won' | 'lost';
export type Cell = { x: number; z: number };
export type Flower = Cell & { open: boolean };
type RecordOfRing = { from: Cell; changed: Flower[] };

export function index({ x, z }: Cell) {
  return z * 7 + x;
}

export function cells(map: string[], valid: string) {
  const matches: Cell[] = [];
  map.forEach((row, z) => {
    for (let x = 0; x < row.length; x++) {
      if (valid.includes(row.charAt(x))) matches.push({ x, z });
    }
  });
  return matches;
}

export const count = ponds.length;
export const layouts = ponds.map(p => p.map);

export class Garden {
  readonly spec;
  readonly pads;
  readonly flowers;
  readonly history: RecordOfRing[] = [];
  bee: Cell;
  phase: Phase = 'playing';

  constructor(readonly stage: number) {
    this.spec = ponds[stage - 1]!;
    const map = this.spec.map;
    this.pads = cells(map, 'S.');
    this.bee = cells(map, 'S')[0]!;
    this.flowers = cells(map, 'bo').map(({ x, z }) => ({
      x, z, open: map[z]!.charAt(x) === 'o',
    }));
  }

  get left() { return this.spec.rings - this.history.length; }
  get opened() { return this.flowers.filter(f => f.open).length; }

  move(key: Direction) {
    if (this.phase !== 'playing') return false;
    const [dx, dz] = directions[key];
    const next = this.pads.find(p => p.x === this.bee.x + dx && p.z === this.bee.z + dz);
    if (!next) return false;
    this.bee = next;
    return true;
  }

  ring(targets: Flower[]) {
    if (this.phase !== 'playing' || targets.length === 0) return false;
    this.history.push({ from: this.bee, changed: targets });
    for (const flower of targets) flower.open = !flower.open;
    if (this.opened === this.flowers.length) {
      this.phase = this.stage === count ? 'won' : 'cleared';
    } else if (this.left === 0) {
      this.phase = 'lost';
    }
    return true;
  }

  undo() {
    if (this.phase === 'won' || this.phase === 'cleared') return false;
    const last = this.history.pop();
    if (!last) return false;
    this.bee = last.from;
    for (const f of last.changed) f.open = !f.open;
    this.phase = 'playing';
    return true;
  }
}
