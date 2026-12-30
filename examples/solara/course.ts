import * as T from '@tide3d/three';
import { Route } from '@tide3d/engine/kits';
import { type V, mod, clamp, full, PI } from './kit';
// The circuit is parameterised in metres. Road, steering and opponents use the same arc-length table.
const knots: V[] = [
  [0, 2, 0],
  [0, 2, -38],
  [7, 2.8, -82],
  [49, 5, -142],
  [127, 9, -163],
  [204, 12, -142],
  [226, 9, -78],
  [184, 6, -13],
  [209, 3, 51],
  [300, 2.7, 88],
  [326, 3, 145],
  [284, 4.4, 207],
  [208, 7.5, 216],
  [137, 11, 171],
  [83, 7, 179],
  [28, 4, 215],
  [-46, 4, 212],
  [-83, 3, 163],
  [-78, 2, 113],
  [-24, 2, 84],
  [0, 2, 54],
  [0, 2, 24],
];
const curve = new T.CatmullRomCurve3(
  knots.map((v) => new T.Vector3(...v)),
  true,
  'centripetal',
);
curve.arcLengthDivisions = 2400;
export const route = new Route(curve, { segments: 1600, tangentStep: 1 });
export const length = route.length;
export const center = (s: number): V => route.center(s).toArray();
// Ink bakes numeric triples as vertex colours and positions.
export function frame(s: number) {
  const f = route.frame(s);
  return { yaw: f.yaw, point: (x = 0, y = 0, z = 0): V => f.point(x, y, z).toArray() };
}
export function curvature(s: number) {
  const d = route.frame(s - 4).yaw - route.frame(s + 4).yaw;
  return (mod(d + PI, full) - PI) / 8;
}
export const pads = [
  { s: 81, x: 3.15 },
  { s: 260, x: -3.15 },
  { s: 445, x: 0 },
  { s: 665, x: 3.15 },
  { s: 858, x: -3.15 },
  { s: 1040, x: 0 },
  { s: length - 143, x: 3.15 },
];
export const gap = (a: number, b: number) => route.gap(a, b);
export const laps = 2,
  finish = laps * length,
  grid = -32;
export const lapAt = (s: number) => clamp(1 + Math.floor(s / length), 1, laps);

// The visual gate, player collision line, flow and map all use circuit metres.
export const zone = { start: 200, end: 284, side: 1 } as const;
export const closeTick = 210, openTick = 510;
export const pace = [54.3, 50.8, 47.2, 44.6, 41.7];
export function lineup(speeds = pace) {
  return {
    length,
    offset: 3.45,
    gap: 5.75,
    acceleration: 14,
    changeSeconds: 0.7,
    zone,
    agents: speeds.map((cruise, id) => ({
      s: grid + 4.92 * (id + 1),
      side: id % 2 ? 1 as const : -1 as const,
      cruise,
    })),
  };
}
