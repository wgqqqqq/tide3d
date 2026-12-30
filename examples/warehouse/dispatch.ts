import * as T from '@tide3d/three';
import { Flow, Route } from '@tide3d/engine/kits';

// The long front straight holds two transverse transfer bridges and one service bay.
const corners = [
  [-12, 0],
  [-12, 2.5],
  [-10.54, 6.04],
  [-7, 7.5],
  [-3.5, 7.5],
  [0, 7.5],
  [3.5, 7.5],
  [7, 7.5],
  [10.54, 6.04],
  [12, 2.5],
  [12, 0],
  [12, -2.5],
  [10.54, -6.04],
  [7, -7.5],
  [3.5, -7.5],
  [0, -7.5],
  [-3.5, -7.5],
  [-7, -7.5],
  [-10.54, -6.04],
  [-12, -2.5],
];
const curve = new T.CatmullRomCurve3(
  corners.map(([x, z]) => new T.Vector3(x, 0, z)),
  true,
);
curve.arcLengthDivisions = 1600;
export const route = new Route(curve, { segments: 800 });
export const pickup = 11.4,
  drop = 23.4;
export const zone = { start: 14, end: 22, side: 1 } as const;
const small = [
  { s: 9, side: 1, cruise: 4 },
  { s: 9, side: -1, cruise: 2.4 },
  { s: 5.65, side: 1, cruise: 4.6 },
  { s: 5.65, side: -1, cruise: 4.2 },
  { s: 2, side: 1, cruise: 3.2 },
  { s: 35, side: -1, cruise: 3.8 },
] as const;

export class Shift {
  readonly flow: Flow;
  readonly scale: number;
  readonly goal: number;
  readonly manifest = new Map<number, number>();
  private last: number[];
  state: 'ready' | 'moving' | 'complete' = 'ready';
  closed = false;
  picked = 0;
  delivered = 0;
  cleared = 0;
  peakWaiting = 0;
  lastDrop = -60;

  readonly bulk: boolean;
  constructor(bulk: boolean) {
    this.bulk = bulk;
    this.scale = bulk ? 0.45 : 1;
    this.goal = bulk ? 16 : 4;
    const agents = bulk
      ? Array.from({ length: 100 }, (_, id) => ({
          s: 9 - (Math.floor(id / 2) * route.length) / 50,
          side: id % 2 ? (-1 as const) : (1 as const),
          cruise: 2.6 + (id % 7) * 0.13,
        }))
      : small;
    this.flow = new Flow({
      length: route.length,
      offset: 1.1,
      gap: bulk ? 1.25 : 2.85,
      acceleration: 4,
      changeSeconds: 0.72,
      agents,
      zone,
    });
    this.last = agents.map((a) => a.s);
  }

  step() {
    if (this.state !== 'moving') return;
    const stats = this.flow.step(this.closed);
    this.peakWaiting = Math.max(this.peakWaiting, stats.waiting);
    for (const { id, s } of this.flow.agents) {
      const before = this.last[id];
      // Count crossings instead of testing a tolerance. A stopped cart cannot
      // claim a second tote, and signed distances work across the lap seam.
      const load = pickup + (Math.floor((before - pickup) / route.length) + 1) * route.length;
      if (this.picked < this.goal && s >= load) {
        this.manifest.set(id, load);
        this.picked++;
      }
      const from = this.manifest.get(id);
      if (from !== undefined && s >= from + drop - pickup) {
        this.manifest.delete(id);
        this.delivered++;
        this.lastDrop = stats.tick;
      }
      this.last[id] = s;
    }
    if (this.delivered === this.goal) this.state = 'complete';
  }

  trial() {
    return {
      ...this.flow.stats,
      state: this.state,
      closed: this.closed,
      picked: this.picked,
      onboard: this.manifest.size,
      delivered: this.delivered,
      goal: this.goal,
      cleared: this.cleared,
      peakWaiting: this.peakWaiting,
      agents: this.flow.agents.length,
      lead: this.flow.agents[0].s,
    };
  }
}
