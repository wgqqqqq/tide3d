import * as T from '@tide3d/three';
import { V, unit, plus, mix, mod, clamp, atan2, full, PI } from './kit';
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
export const length = curve.getLength();
const N = 1600,
  points = curve.getSpacedPoints(N);
export function center(s: number): V {
  const j = (mod(s, length) * N) / length,
    i = Math.floor(j),
    a = points[i],
    b = points[i + 1];
  return [mix(a.x, b.x, j - i), mix(a.y, b.y, j - i), mix(a.z, b.z, j - i)];
}
export function frame(s: number) {
  const p = center(s),
    t = unit(plus(center(s + 1), center(s - 1), -1)),
    side = unit([-t[2], 0, t[0]]);
  const yaw = atan2(-t[0], -t[2]);
  return {
    p,
    t,
    side,
    yaw,
    point: (x: number, y = 0, z = 0): V => [
      p[0] + x * side[0] - z * t[0],
      p[1] + y - z * t[1],
      p[2] + x * side[2] - z * t[2],
    ],
  };
}
export function curvature(s: number) {
  const d = frame(s - 4).yaw - frame(s + 4).yaw;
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
export const gap = (a: number, b: number) => mod(a - b + length * 0.5, length) - length * 0.5;
export const laps = 2,
  finish = laps * length,
  grid = -32;
export const lapAt = (s: number) => clamp(1 + Math.floor(s / length), 1, laps);
export function pose(obj: T.Object3D, s: number, x: number, height: number, slip = 0) {
  const f = frame(s);
  obj.position.set(...f.point(x, height));
  obj.rotation.set(Math.asin(f.t[1]), f.yaw + slip, 0, 'YXZ');
}
