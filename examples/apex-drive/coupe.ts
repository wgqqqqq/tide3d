import * as T from '@tide3d/three';
import { Panels, clamp, finish, grain, lamp, patch, tau, type XYZ } from './surface';

const axle = 1.345;
const dark = finish(0x0b0d11, 0.23, 0.38);
const cavity = finish(0x020306, 0.02, 0.88);
const glass = finish(0x243545, 0.7, 0.137);
const alloy = finish(0xdce2ed, 0.94, 0.23);
const graphite = finish(0x303944, 0.88, 0.25);
const amber = lamp(0xff7224, 1.3);
const white = lamp(0xd4f9ff, 3.4);
const scarlet = lamp(0xff0414, 3.4);
const weave = new T.MeshStandardMaterial({
  color: 0x242a30,
  roughness: 0.38,
  metalness: 0.56,
  side: T.DoubleSide,
  ...grain(96, 0.35, true),
});

// Cubic stations run from the diffuser to the nose. The final column pulls
// the bow back at the corners so the bumper wraps around both front wheels.
const stations = [
  // z      half breadth    spine    shoulder     sweep
  [-2.23, 0.952, 0.79, 0.788, 0.176],
  [-2.03, 1.022, 0.788, 0.794, 0.102],
  [-1.73, 1.067, 0.762, 0.835, 0.018],
  [-1.32, 1.08, 0.751, 0.878, 0],
  [-0.88, 1.044, 0.708, 0.791, 0],
  [-0.34, 0.986, 0.653, 0.705, 0],
  [0.34, 0.963, 0.627, 0.686, 0],
  [0.86, 1.014, 0.676, 0.725, 0],
  [1.31, 1.039, 0.621, 0.847, 0],
  [1.56, 1.031, 0.584, 0.807, 0],
  [1.86, 1.004, 0.534, 0.724, -0.03],
  [2.12, 0.962, 0.486, 0.605, -0.101],
  [2.29, 0.934, 0.412, 0.475, -0.191],
];

function spline(rows: number[][], z: number, k: number) {
  let i = 1;
  while (i < rows.length - 1 && rows[i][0] < z) i++;
  const p = rows[Math.max(i - 2, 0)],
    a = rows[i - 1],
    b = rows[i],
    q = rows[Math.min(i + 1, rows.length - 1)];
  const h = b[0] - a[0],
    t = clamp((z - a[0]) / h),
    u = 1 - t;
  const m = ((b[k] - p[k]) * h) / (b[0] - p[0]),
    n = ((q[k] - a[k]) * h) / (q[0] - a[0]);
  return (1 + 2 * t) * u * u * a[k] + t * t * (1 + 2 * u) * b[k] + t * u * (m * u - n * t);
}
const profile = (z: number, k: number) => spline(stations, z, k);
const well = (z: number) => {
  const r = Math.abs(Math.abs(z) - axle);
  return r < 0.428
    ? 0.365 + Math.sqrt(0.428 ** 2 - r ** 2)
    : 0.125 + 0.24 * clamp((0.448 - r) / 0.02);
};
function deck(z: number, u: number, s: number, offset = 0): XYZ {
  const w = profile(z, 1),
    center = profile(z, 2),
    shoulder = profile(z, 3);
  const rise = clamp((u - 0.37) / 0.47);
  const y =
    center +
    (shoulder - center) * rise * rise * (3 - 2 * rise) -
    0.023 * Math.sin(u * Math.PI * 1.37) ** 2 -
    0.057 * clamp((u - 0.84) / 0.16) ** 2 +
    0.009 * Math.exp(-((u - 0.53) ** 2) / 0.00063);
  return [s * u * w, y + offset, z + profile(z, 4) * u * u];
}

function side(z: number, v: number, s: number, offset = 0): XYZ {
  const [x, top, p] = deck(z, 1, s);
  const sill = well(z);
  const scoop = Math.exp(-(((z + 0.29) / 0.48) ** 2));
  const depth =
    0.018 * Math.sin(v * 3.42) - 0.045 * v * v - scoop * 0.113 * Math.sin(Math.PI * v) ** 2;
  return [x + s * (offset + depth), top + (sill - top) * v, p];
}

const cabin = [
  // z     roof   roof edge     belt
  [-1.65, 0.781, 0.5, 0.74],
  [-1.25, 0.896, 0.544, 0.811],
  [-0.845, 1.084, 0.611, 0.84],
  [-0.46, 1.195, 0.635, 0.853],
  [-0.18, 1.217, 0.634, 0.864],
  [0.075, 1.189, 0.626, 0.875],
  [0.368, 1.08, 0.596, 0.896],
  [0.716, 0.866, 0.551, 0.912],
  [0.987, 0.667, 0.501, 0.903],
];
function windowAt(z: number, u: number, s: number, offset = 0): XYZ {
  const crown = spline(cabin, z, 1),
    w = spline(cabin, z, 2),
    belt = spline(cabin, z, 3);
  const rim = profile(z, 2) - 0.071;
  const v = clamp((u - 0.72) / 0.28);
  const x = w * Math.min(u / 0.72, 1) + (belt - w) * v;
  const y = crown - 0.039 * u * u - (crown - rim - 0.039) * v ** 1.38;
  return [s * (x + offset * v), y + offset, z + 0.067 * (1 - u * u) * Math.cos(z * 2.8)];
}
const points = (count: number, f: (t: number) => XYZ) =>
  Array.from({ length: count + 1 }, (_, i) => f(i / count));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function shell(outer: T.MeshPhysicalMaterial) {
  const panel = new Panels();
  const ends = [-2.23, 2.29];
  // Concentrate samples at the transitions between arches and door sills.
  const zs = [...Array.from({ length: 91 }, (_, i) => mix(ends[0], ends[1], i / 90))];
  for (const sign of [-1, 1])
    for (const side of [-1, 1]) {
      zs.push(sign * axle + side * 0.448);
      for (let i = 0; i <= 14; i++)
        zs.push(sign * axle + side * 0.428 * Math.cos((i / 14) * Math.PI * 0.5));
    }
  const knots = [...new Set(zs)].sort((a, b) => a - b);
  const longitudinal = (t: number) => knots[Math.round(t * (knots.length - 1))];

  for (const s of [-1, 1]) {
    const rev = s > 0;
    panel.add(
      outer,
      patch(40, 110, (u, v) => deck(mix(-2.23, 2.29, v), u, s), rev),
    );
    panel.add(
      outer,
      patch(12, knots.length - 1, (u, v) => side(longitudinal(v), u, s), rev),
    );
    // The arch lip rolls inward to an opaque wheel liner.
    for (const z of [-axle, axle]) {
      const lip = (t: number, d: number): XYZ => {
        const pt = side(z - 0.428 * Math.cos(t * Math.PI), 1, s, 0.012);
        return [pt[0] - s * d, pt[1] - 0.003, pt[2]];
      };
      panel.add(
        dark,
        patch(1, 50, (u, v) => lip(v, u * 0.36), rev),
      );
      for (const d of [-1, 1]) {
        panel.add(
          dark,
          patch(
            3,
            3,
            (u, v) => {
              const [x, y, w] = side(z + d * (0.428 + 0.02 * v), 1, s);
              return [x - s * u * 0.315, y, w];
            },
            rev,
          ),
        );
      }
      panel.line(
        outer,
        points(26, (t) => lip(t, -0.003)),
        0.014,
      );
      panel.box(cavity, [s * 0.692, 0.395, z], [0.04, 0.52, 0.81]);
    }
    for (const z of [-1, 1]) {
      const p0 = side(z > 0 ? 2.29 : -2.23, 1, s);
      const p1 = side(z * 1.816, 1, s);
      panel.line(
        weave,
        [
          [p0[0], 0.121, p0[2]],
          [p0[0] * 1.052, 0.11, p0[2] - 0.013 * z],
          [p1[0], 0.111, p1[2]],
        ],
        0.018,
      );
    }
    panel.add(
      glass,
      patch(28, 44, (u, v) => windowAt(mix(-1.65, 0.987, v), u, s), rev),
    );
    panel.add(
      outer,
      patch(26, 16, (u, v) => windowAt(mix(-0.8, 0.085, v), u * 0.732, s, 0.009), rev),
    );
    panel.line(
      outer,
      points(19, (t) => windowAt(mix(-0.875, 0.929, t), 0.743, s, 0.007)),
      0.023,
    );
    panel.line(
      dark,
      points(14, (t) => windowAt(mix(-0.73, -0.43, t), 0.922 - 0.19 * t, s, 0.008)),
      0.026,
    );
    panel.line(
      dark,
      points(15, (t) => windowAt(0.09 + 0.817 * t, 0.741 + 0.042 * t, s, 0.008)),
      0.017,
    );
    panel.line(
      dark,
      points(16, (t) => windowAt(mix(-0.87, 0.83, t), 0.96, s, 0.008)),
      0.014,
    );
    // Rear flying buttress.
    panel.add(
      outer,
      patch(
        8,
        24,
        (u, v) => windowAt(-1.62 + v * (1.15 - 0.44 * u), 0.72 + 0.246 * u, s, 0.015),
        rev,
      ),
    );
    // Front trunk cut line, shoulder seam, and black recessed blade.
    panel.line(
      dark,
      points(29, (t) => deck(0.94 + 1.264 * t, 0.57 - 0.193 * t, s, 0.001)),
      0.004,
    );
    panel.line(
      dark,
      points(20, (t) => side(-0.799 + 1.49 * t, 0.103, s, 0.005)),
      0.004,
    );
    panel.line(
      dark,
      points(14, (t) => side(0.69 + 0.135 * Math.sin(t * 3.2) - 0.315 * t, t, s, 0.004)),
      0.004,
    );
    panel.line(
      dark,
      points(16, (t) => side(-0.577 + 0.147 * t, t, s, 0.005)),
      0.004,
    );
    panel.line(
      graphite,
      points(5, (t) => side(-0.38 + 0.17 * t, 0.195, s, 0.008)),
      0.013,
    );
    panel.add(
      cavity,
      patch(
        12,
        24,
        (u, v) => {
          const t = 0.062 + 0.743 * v;
          return side(-0.831 + u * (0.12 + 0.59 * v), t, s, 0.012);
        },
        !rev,
      ),
    );
    panel.add(
      weave,
      patch(
        5,
        22,
        (u, v) => {
          const z = -0.819 + 0.693 * v;
          return side(z, 0.111 + 0.706 * v + u * 0.085, s, 0.027);
        },
        rev,
      ),
    );
    panel.line(
      outer,
      points(14, (t) => side(-0.799 + 0.865 * t, 0.112 + 0.801 * t, s, 0.039)),
      0.02,
    );
    panel.line(
      weave,
      points(22, (t) => side(-0.902 + 1.803 * t, 0.956, s, 0.101)),
      0.044,
    );
    panel.line(
      outer,
      points(22, (t) => side(-0.885 + 1.782 * t, 0.93, s, 0.14)),
      0.009,
    );
    // Twin side mirror and turn signal.
    panel.line(
      dark,
      [
        [s * 0.853, 0.698, 0.552],
        [s * 0.994, 0.79, 0.572],
        [s * 1.077, 0.831, 0.569],
      ],
      0.019,
    );
    panel.add(
      outer,
      new T.SphereGeometry(1, 16, 10).scale(0.15, 0.054, 0.086).translate(s * 1.064, 0.843, 0.559),
    );
    panel.add(
      glass,
      new T.SphereGeometry(1, 16, 8).scale(0.129, 0.041, 0.021).translate(s * 1.066, 0.843, 0.509),
    );
    panel.line(
      amber,
      [
        [s * 1.124, 0.839, 0.631],
        [s * 1.188, 0.839, 0.604],
      ],
      0.004,
    );

    // Tapered LED inlay with a dark surround, two blades and projector cells.
    const eye = (u: number, v: number, dy: number) => {
      const edge = 0.51 + 0.45 * u;
      const depth = 2.24 - 0.173 * u - 0.177 * u * u;
      return deck(depth - (0.021 + 0.183 * Math.sin(u * 2.91) ** 0.62) * v, edge, s, dy);
    };
    panel.add(
      cavity,
      patch(34, 7, (u, v) => eye(u, v, 0.008), !rev),
    );
    for (const row of [0.16, 0.72]) {
      panel.line(
        white,
        points(15, (t) => eye(0.033 + 0.908 * t, row, 0.019)),
        0.008,
      );
    }
    for (let i = 0; i < 4; i++) {
      const p = eye(0.338 + 0.117 * i, 0.457, 0.023);
      panel.add(white, new T.SphereGeometry(0.014, 8, 6).translate(...p));
    }
    panel.line(
      amber,
      points(6, (t) => eye(0.93, t, 0.017)),
      0.007,
    );
    for (let i = 0; i < 3; i++) {
      panel.add(
        weave,
        patch(
          7,
          3,
          (u, v) => deck(1.02 + 0.071 * i + 0.041 * v + 0.075 * u, 0.696 + 0.18 * u, s, 0.003),
          rev,
        ),
      );
    }
    // Recesses and louvers in the hood.
    panel.add(
      weave,
      patch(
        12,
        12,
        (u, v) => deck(1.078 + 0.572 * v, 0.159 + 0.065 * v + (0.316 - 0.207 * v) * u, s, 0.004),
        rev,
      ),
    );
    for (let i = 0; i < 4; i++)
      panel.line(
        dark,
        points(5, (t) =>
          deck(1.15 + 0.09 * i, 0.189 + 0.014 * i + (0.238 - 0.034 * i) * t, s, 0.012),
        ),
        0.012,
      );

    for (const z of ends) {
      const front = z > 0,
        sign = front ? 1 : -1;
      const lower = (u: number, v: number, d = 0): XYZ => {
        const [x, h, p] = deck(z, u, s);
        return [x * (1 - 0.045 * v), mix(h, 0.121, v), p + sign * (d - 0.065 * Math.sin(v * 3.7))];
      };
      panel.add(outer, patch(32, 9, lower, front === rev));
      panel.add(
        weave,
        patch(
          21,
          1,
          (u, v) => {
            const [x, , p] = lower(u, 1);
            return [x * 1.066, 0.11, p + sign * (0.055 - 0.45 * v)];
          },
          front !== rev,
        ),
      );
      panel.add(
        weave,
        patch(
          23,
          3,
          (u, v) => {
            const [x, , p] = lower(u, 1);
            return [
              x * 1.063,
              0.11 + 0.032 * v,
              p + sign * (0.028 + 0.028 * Math.cos(v * Math.PI)),
            ];
          },
          front !== rev,
        ),
      );
      const grille = (u: number, v: number, d: number) => {
        const a = front ? 0.499 : 0.92;
        return lower(
          u * (a + 0.128 * v - 0.087 * v ** 9),
          front ? 0.17 + 0.745 * v : 0.123 + 0.694 * v,
          d,
        );
      };
      panel.add(
        cavity,
        patch(18, 8, (u, v) => grille(u, v, 0.009), front === rev),
      );
      for (let j = 1; j <= 8; j++)
        panel.line(
          graphite,
          points(12, (t) => grille(t, j / 9, 0.013)),
          0.003,
        );
      if (front) {
        const wing = (u: number, v: number, d: number) =>
          lower(0.58 + 0.133 * v + (0.384 - 0.123 * v) * u, 0.168 + 0.706 * v - 0.069 * u, d);
        panel.add(
          cavity,
          patch(14, 12, (u, v) => wing(u, v, 0.011), rev),
        );
        for (let i = 0; i < 3; i++)
          panel.line(
            weave,
            points(10, (t) => wing(t, 0.28 + 0.216 * i, 0.034)),
            0.014,
          );
        panel.line(
          outer,
          points(9, (t) => wing(0.05, t, 0.04)),
          0.018,
        );
        panel.line(
          white,
          points(9, (t) => wing(0.883, t * 0.78 + 0.086, 0.033)),
          0.007,
        );
      } else {
        panel.line(
          scarlet,
          points(15, (t) => grille(t, 0.127, 0.031)),
          0.011,
        );
        panel.line(
          scarlet,
          points(10, (t) => grille(0.448 + 0.551 * t, 0.22, 0.032)),
          0.008,
        );
        for (let j = 0; j < 3; j++) {
          panel.add(
            weave,
            patch(
              7,
              2,
              (u, v) => deck(-1.768 - 0.093 * j + 0.045 * v, 0.284 + u * 0.355, s, 0.007),
              rev,
            ),
          );
        }
        panel.line(
          weave,
          points(16, (t) => deck(-2.22, t, s, 0.013)),
          0.019,
        );
        for (let i = 0; i < 3; i++)
          panel.box(weave, [s * (0.151 + 0.122 * i), 0.129, -2.137], [0.026, 0.132, 0.34]);
        for (const x of [0.57, 0.713]) {
          panel.add(
            alloy,
            new T.TorusGeometry(0.066, 0.009, 6, 24).translate(s * x, 0.253, -2.247 + 0.098 * x),
          );
          panel.add(
            cavity,
            new T.CylinderGeometry(0.064, 0.065, 0.128, 24)
              .rotateX(Math.PI / 2)
              .translate(s * x, 0.253, -2.178 + 0.098 * x),
          );
        }
      }
    }
  }
  panel.box(weave, [0, 0.149, 0], [1.55, 0.091, 4.052]);
  panel.line(
    alloy,
    [
      [-0.048, 0.463, 2.218],
      [0, 0.438, 2.255],
      [0.048, 0.463, 2.218],
    ],
    0.009,
  );
  return panel.group();
}

function wheel() {
  const p = new Panels();
  const tire = new T.MeshStandardMaterial({
    color: 0x141519,
    roughness: 0.87,
    metalness: 0.03,
    side: T.DoubleSide,
    ...grain(128, 0.16),
  });
  const brake = finish(0x676475, 0.68, 0.35);
  const ring = (m: T.Material, x: number, r: number, w: number) =>
    p.add(m, new T.TorusGeometry(r, w, 8, 56).rotateY(Math.PI / 2).translate(x, 0, 0));
  const drum = (m: T.Material, x: number, r: number, w: number) =>
    p.add(m, new T.CylinderGeometry(r, r, w, 56).rotateZ(Math.PI / 2).translate(x, 0, 0));
  const sections = [
    [-0.16, 0.29],
    [-0.164, 0.328],
    [-0.15, 0.35],
    [-0.125, 0.36],
    [-0.082, 0.364],
    [0.087, 0.364],
    [0.137, 0.36],
    [0.154, 0.35],
    [0.16, 0.336],
    [0.16, 0.292],
    [0.133, 0.284],
    [-0.16, 0.29],
  ];
  p.add(
    tire,
    patch(56, sections.length - 1, (u, v) => {
      const [x, r] = sections[Math.round(v * (sections.length - 1))];
      return [x, r * Math.cos(u * tau), r * Math.sin(u * tau)];
    }),
  );
  ring(tire, 0.161, 0.315, 0.0027);
  for (const x of [-0.102, -0.054, 0.054, 0.102]) ring(cavity, x, 0.36, 0.005);
  drum(cavity, -0.062, 0.296, 0.17);
  drum(brake, 0.061, 0.223, 0.018);
  ring(dark, 0.07, 0.188, 0.0018);
  ring(graphite, 0.133, 0.273, 0.019);
  ring(alloy, 0.151, 0.283, 0.0035);
  drum(graphite, 0.104, 0.078, 0.064);
  drum(alloy, 0.139, 0.038, 0.012);
  drum(cavity, 0.146, 0.032, 0.008);
  for (let i = 0; i < 5; i++) {
    const theta = (tau * i) / 5;
    const polar = (x: number, r: number, a: number): XYZ => [
      x,
      r * Math.cos(theta + a),
      r * Math.sin(theta + a),
    ];
    for (const d of [-1, 1]) {
      p.line(
        graphite,
        [
          polar(0.13, 0.055, 0),
          polar(0.127, 0.142, 0.117),
          polar(0.17, 0.219, 0.129 + d * 0.114),
          polar(0.156, 0.278, 0.1 + d * 0.233),
        ],
        0.015,
      );
      p.line(
        alloy,
        [
          polar(0.145, 0.058, 0.002),
          polar(0.142, 0.142, 0.124),
          polar(0.185, 0.219, 0.131 + d * 0.114),
          polar(0.17, 0.278, 0.1 + d * 0.233),
        ],
        0.005,
      );
    }
    p.add(
      alloy,
      new T.CylinderGeometry(0.008, 0.008, 0.013, 6)
        .rotateZ(Math.PI / 2)
        .translate(...polar(0.14, 0.052, 0.63)),
    );
    for (let j = 0; j < 6; j++)
      p.add(
        dark,
        new T.CircleGeometry(0.006, 6)
          .rotateY(Math.PI / 2)
          .translate(...polar(0.073, 0.217 - (j % 2) * 0.019, j * 0.207)),
      );
  }
  return p.group();
}

export function coupe() {
  const paint = new T.MeshPhysicalMaterial({
    color: 0xdc250e,
    metalness: 0.55,
    roughness: 0.246,
    clearcoat: 1,
    clearcoatRoughness: 0.112,
    side: T.DoubleSide,
    ...grain(128, 0.018),
  });
  const chassis = new T.Group();
  chassis.name = 'Apex / coupe';
  const body = shell(paint);
  chassis.add(body);
  const rim = wheel(),
    caliperColor = finish(0xff9707, 0.28, 0.25);
  const wheels = [];
  for (const s of [-1, 1])
    for (const z of [-axle, axle]) {
      const carrier = new T.Group(),
        hub = rim.clone();
      const caliper = new T.Mesh(new T.BoxGeometry(0.068, 0.173, 0.063), caliperColor);
      caliper.position.set(s * 0.084, 0, -0.203);
      if (s < 0) hub.rotation.y = Math.PI;
      carrier.add(hub, caliper);
      carrier.position.set(s * (z > 0 ? 0.865 : 0.9), 0.365, z);
      wheels.push({ carrier, hub, z, s });
      chassis.add(carrier);
    }
  return { chassis, body, wheels, paint };
}
