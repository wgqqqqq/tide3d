import * as T from '@tide3d/three';
import { Panels, patch, finish, lamp } from '../apex-drive/surface';
import { dimensions } from './bounds.mjs';
import { contact, stencil } from './markings';

const rubber = finish(0x0b1015, 0.09, 0.7),
  trim = finish(0x1e272f, 0.51, 0.33);
const aluminium = finish(0xa2b6ba, 0.8, 0.29),
  glass = finish(0x192936, 0.55, 0.115);
const lampRed = lamp(0xff0712, 2.15),
  blinker = lamp(0xff7715, 2.7),
  headlight = lamp(0xffe5be, 3.1);
export const palette = [
  0x295371, 0xc7bbb0, 0x1f505d, 0xb74828, 0x263442, 0xe4d5b5, 0x49665d, 0x802531,
];
const plate = stencil('TIDE-07', 0x131b25, 0xd8dbcf);
const label = stencil('PORT', 0xceccbb, 0x26333b);

// Loft continuous panels across width, height, longitudinal stations (nose to tail).
function shell(p: Panels, m: T.Material, stations: number[][]) {
  p.add(
    m,
    patch(16, stations.length - 1, (u, v) => {
      const [z, w, lo, hi] = stations[Math.round(v * (stations.length - 1))];
      const a = 2 * u - 1;
      return [
        a * w,
        hi + (lo - hi) * Math.abs(a) ** 5,
        z - 0.05 * a * a * Math.sign(z) * Math.min(1, Math.abs(z)),
      ];
    }),
  );
  for (const side of [-1, 1]) {
    const edge = (z: number) => {
      const a = Math.abs(z - (z < 0 ? -1.404 : 1.377));
      return a <= 0.376
        ? 0.345 + Math.sqrt(0.376 ** 2 - a * a)
        : 0.16 + 0.185 * Math.max(0, 1 - (a - 0.376) / 0.045);
    };
    p.add(
      m,
      patch(
        100,
        6,
        (u, v) => {
          const z = -2.19 + 4.33 * u;
          let i = 2;
          while (i < stations.length - 3 && stations[i][0] < z) i++;
          const a = stations[i - 1],
            b = stations[i],
            t = (z - a[0]) / (b[0] - a[0]);
          const w = a[1] + t * (b[1] - a[1]),
            top = a[2] + t * (b[2] - a[2]);
          return [
            side * (w - 0.042 * (1 - v) ** 3 + 0.014 * Math.sin(v * 3.14)),
            edge(z) * (1 - v) + top * v,
            z - 0.05 * Math.sign(z) * Math.min(1, Math.abs(z)),
          ];
        },
        side < 0,
      ),
    );
    // Join each end cap to the wheel arch without extrapolating the shoulder.
    for (const end of [-1, 1]) {
      const rows = end < 0 ? [stations[0], stations[1]] : stations.slice(-4).reverse();
      p.add(
        m,
        patch(
          1,
          rows.length - 1,
          (u, v) => {
            const [z, w, h] = rows[Math.round(v * (rows.length - 1))];
            return [side * (w - 0.042 * (1 - u)), 0.16 + u * (h - 0.16), z - end * 0.05];
          },
          end * side > 0,
        ),
      );
    }
    for (const center of [-1.404, 1.377]) {
      const arch = (r: number) =>
        Array.from({ length: 25 }, (_, j) => {
          const a = (Math.PI * j) / 24;
          return [side * 0.978, 0.345 + r * Math.sin(a), center + r * Math.cos(a)] as [
            number,
            number,
            number,
          ];
        });
      p.line(trim, arch(0.362), 0.022);
      p.line(m, arch(0.388), 0.022);
    }
  }
}
function saloon(p: Panels, m: T.Material) {
  shell(p, m, [
    [-2.23, 0.808, 0.19, 0.19],
    [-2.19, 0.88, 0.661, 0.684],
    [-1.96, 0.94, 0.74, 0.78],
    [-1.41, 0.97, 0.82, 0.83],
    [-0.83, 0.948, 0.86, 0.89],
    [0.31, 0.915, 0.85, 0.91],
    [1.31, 0.97, 0.905, 0.97],
    [1.86, 0.951, 0.93, 0.97],
    [2.14, 0.89, 0.928, 0.96],
    [2.24, 0.89, 0.71, 0.74],
    [2.23, 0.88, 0.38, 0.41],
    [2.148, 0.847, 0.164, 0.164],
  ]);
  const glassRows = [
    [-1.12, 0.851, 0.82, 0.87],
    [-0.38, 0.727, 1.232, 1.318],
    [-0.12, 0.71, 1.27, 1.38],
    [0.66, 0.732, 1.254, 1.366],
    [1.62, 0.837, 0.9, 0.95],
  ];
  p.add(
    glass,
    patch(16, 4, (u, v) => {
      const [z, w, h, top] = glassRows[Math.round(v * 4)],
        x = 2 * u - 1;
      return [w * x, top + (h - top) * x * x, z];
    }),
  );
  p.add(
    m,
    patch(12, 5, (u, v) => {
      const x = 2 * u - 1;
      return [x * 0.721, 1.404 - 0.102 * x * x - 0.069 * (2 * v - 1) ** 2, v * 1.03 - 0.376];
    }),
  );
  p.box(trim, [0, 0.258, 0], [1.6, 0.17, 4.28]);
  p.box(rubber, [0, 0.431, -2.211], [1.341, 0.235, 0.065]);
  for (let j = 0; j < 4; j++) p.box(steel, [0, 0.35 + j * 0.051, -2.251], [1.25, 0.009, 0.018]);
  p.add(plate, new T.PlaneGeometry(0.4, 0.103).rotateY(Math.PI).translate(0, 0.443, -2.266));
  p.box(trim, [0, 0.187, -2.18], [1.609, 0.048, 0.163]);
  p.line(
    aluminium,
    [
      [-0.739, 0.238, -2.204],
      [0, 0.212, -2.25],
      [0.739, 0.238, -2.204],
    ],
    0.011,
  );
  for (const s of [-1, 1]) {
    p.line(
      aluminium,
      [
        [s * 0.887, 0.814, -1.039],
        [s * 0.92, 0.852, 0.12],
        [s * 0.942, 0.912, 1.53],
      ],
      0.012,
    );
    for (const z of [-0.917, 0.17, 0.946])
      p.line(
        trim,
        [
          [s * 0.952, 0.812, z],
          [s * 0.955, 0.67, z + 0.033],
          [s * 0.942, 0.349, z + 0.027],
          [s * 0.931, 0.241, z - 0.051],
        ],
        0.006,
      );
    const eye = (u: number, v: number, offset: number): [number, number, number] => {
      const x = 0.368 + 0.49 * u;
      return [s * x, 0.565 + 0.091 * v + 0.031 * u, -2.214 + 0.069 * x * x + 0.028 * v - offset];
    };
    p.add(
      trim,
      patch(16, 5, (u, v) => eye(u, v, 0.009)),
    );
    for (const v of [0.28, 0.76])
      p.line(
        headlight,
        Array.from({ length: 12 }, (_, j) => eye(0.08 + 0.081 * j, v, 0.016)),
        0.009,
      );
    p.line(blinker, [eye(0.939, 0.24, 0.015), eye(0.939, 0.79, 0.015)], 0.013);
    p.box(trim, [s * 0.747, 0.399, -2.179], [0.119, 0.173, 0.032], [0, -s * 0.21, 0]);
    p.line(
      trim,
      [
        [s * 0.334, 0.691, -2.131],
        [s * 0.453, 0.78, -1.83],
        [s * 0.604, 0.87, -1.196],
      ],
      0.005,
    );
    p.box(rubber, [s * 0.925, 0.832, -0.765], [0.191, 0.05, 0.084]);
    p.add(
      m,
      new T.SphereGeometry(1, 12, 8).scale(0.128, 0.066, 0.098).translate(s * 1.008, 0.872, -0.818),
    );
    p.box(glass, [s * 1.038, 0.87, -0.739], [0.151, 0.076, 0.029]);
    p.add(
      glass,
      patch(
        1,
        4,
        (u, v) => {
          const [z, w, h] = glassRows[Math.round(v * 4)];
          return [s * (w * u + 0.915 * (1 - u)), (0.805 + v * 0.06) * (1 - u) + h * u, z];
        },
        s < 0,
      ),
    );
    for (const r of [0, 1])
      p.line(
        m,
        glassRows.map(([z, w, h]) => [s * (w - 0.035 * r), h + 0.012, z]),
        0.031,
      );
    p.box(trim, [s * 0.824, 1.079, 0.175], [0.066, 0.49, 0.119], [0, 0, s * 0.414]);

    p.box(rubber, [s * 0.961, 0.246, 0], [0.062, 0.115, 1.96]);
    for (const z of [-0.19, 0.817]) p.box(aluminium, [s * 0.923, 0.75, z], [0.05, 0.022, 0.166]);
    const tail = (u: number, v: number, offset: number): [number, number, number] => {
      const x = 0.221 + 0.649 * u;
      return [s * x, 0.704 + 0.142 * v + 0.017 * u, 2.248 - 0.059 * x * x - 0.067 * v + offset];
    };
    p.add(
      rubber,
      patch(22, 4, (u, v) => tail(u, v, 0.009)),
    );
    for (const v of [0.31, 0.68]) {
      p.line(
        lampRed,
        Array.from({ length: 18 }, (_, j) => tail(0.031 + j * 0.054, v, 0.023)),
        0.011,
      );
    }
    p.line(
      lampRed,
      [tail(0.953, 0.68, 0.023), [s * 0.907, 0.812, 2.097], [s * 0.934, 0.82, 1.93]],
      0.012,
    );
    p.box(trim, [s * 0.592, 0.41, 2.22], [0.462, 0.075, 0.031], [0, s * 0.079, 0]);
    p.box(lampRed, [s * 0.69, 0.418, 2.241], [0.225, 0.014, 0.018], [0, s * 0.079, 0]);
    p.box(aluminium, [s * 0.682, 0.275, 2.17], [0.22, 0.084, 0.09]);
    p.box(rubber, [s * 0.682, 0.275, 2.223], [0.188, 0.055, 0.027]);
  }
  p.box(trim, [0, 0.262, 2.131], [1.58, 0.12, 0.147]);
  p.box(lampRed, [0, 0.8, 2.218], [0.56, 0.019, 0.02]);
  p.add(plate, new T.PlaneGeometry(0.429, 0.115).translate(0, 0.524, 2.257));
  p.box(trim, [0, 0.955, 2.113], [1.7, 0.042, 0.129]);
  p.box(aluminium, [0, 0.691, 2.252], [0.14, 0.026, 0.027]);
}
function truck(p: Panels, m: T.Material) {
  p.box(rubber, [0, 0.4, 0], [1.86, 0.36, 4.45]);
  p.box(m, [0, 0.874, -1.548], [1.94, 0.91, 1.5]);
  p.box(glass, [0, 1.55, -1.456], [1.9, 0.72, 1.26], [-0.12, 0, 0]);
  p.box(m, [0, 1.97, -1.38], [1.94, 0.23, 1.287]);
  p.box(trim, [0, 0.497, -2.321], [1.87, 0.22, 0.125]);
  p.box(m, [0, 1.639, 0.797], [2.02, 2.21, 3.13]);
  p.add(
    m,
    patch(16, 8, (u, v) => {
      const x = 2 * u - 1;
      return [
        0.953 * x,
        2.045 + 0.56 * Math.sin(v * 1.39) * (1 - 0.18 * x ** 4),
        -1.986 + v * 1.211,
      ];
    }),
  );
  for (const side of [-1, 1]) {
    p.add(
      m,
      patch(1, 8, (u, v) => [
        side * 0.953,
        2.045 + 0.56 * u * Math.sin(v * 1.39) * 0.82,
        -1.986 + v * 1.211,
      ]),
    );
    p.box(steel, [side * 0.979, 0.857, -1.484], [0.026, 0.033, 1.41]);
    p.box(steel, [side * 0.981, 1.061, -2.107], [0.023, 0.436, 0.032]);
    p.box(steel, [side * 0.981, 1.061, -0.904], [0.023, 0.436, 0.032]);
    p.box(blinker, [side * 0.981, 0.73, -2.088], [0.032, 0.067, 0.196]);
  }
  p.box(steel, [0, 2.758, 0.797], [2.085, 0.084, 3.21]);
  p.box(rubber, [0, 0.963, -2.298], [1.374, 0.413, 0.053]);
  for (let k = 0; k < 6; k++)
    p.box(aluminium, [0, 0.795 + k * 0.064, -2.328], [1.318, 0.016, 0.016]);
  p.box(aluminium, [0, 1.02, -2.35], [0.194, 0.085, 0.028]);
  p.add(plate, new T.PlaneGeometry(0.5, 0.119).rotateY(Math.PI).translate(0, 0.49, -2.396));
  p.box(steel, [0, 2.56, 2.371], [1.48, 0.225, 0.038]);
  for (let k = -3; k <= 3; k++)
    p.box(k % 2 ? lampRed : aluminium, [k * 0.198, 2.56, 2.398], [0.182, 0.096, 0.028]);
  p.add(label, new T.PlaneGeometry(0.494, 0.189).translate(-0.57, 2.128, 2.427));
  p.box(aluminium, [0.644, 1.894, 2.422], [0.273, 0.21, 0.031]);
  for (let j = 0; j < 4; j++) p.box(trim, [0.64, 1.85 + j * 0.036, 2.446], [0.198, 0.013, 0.019]);
  for (const s of [-1, 1]) {
    p.box(headlight, [s * 0.712, 0.687, -2.311], [0.393, 0.145, 0.06]);
    for (const z of [-1.92, -0.938])
      p.box(m, [s * 0.913, 1.591, z], [0.097, 0.78, 0.089], [-0.127, 0, 0]);
    p.box(trim, [s * 1.025, 1.512, -1.898], [0.194, 0.061, 0.064]);
    p.box(steel, [s * 1.089, 1.61, -1.89], [0.082, 0.236, 0.099]);
    p.box(aluminium, [s * 0.424, 1.06, 2.451], [0.397, 0.066, 0.044]);
    p.box(trim, [s * 0.269, 1.06, 2.477], [0.091, 0.131, 0.029]);
    p.box(steel, [s * 0.48, 0.616, 2.421], [0.939, 0.082, 0.058]);
    p.box(trim, [s * 0.965, 1.122, -1.14], [0.034, 0.061, 0.213]);
    p.box(trim, [s * 0.994, 0.376, 0.003], [0.079, 0.111, 1.746]);
    p.box(aluminium, [s * 1.05, 0.723, 0.78], [0.02, 0.078, 3.01]);
    for (let j = 0; j < 5; j++)
      p.box(blinker, [s * 1.067, 0.724, -0.58 + j * 0.69], [0.032, 0.064, 0.234]);
    for (const z of [-1.404, 1.377])
      p.line(
        rubber,
        Array.from({ length: 15 }, (_, j) => [
          s * 1.008,
          0.34 + 0.389 * Math.sin((Math.PI * j) / 14),
          z + 0.389 * Math.cos((Math.PI * j) / 14),
        ]),
        0.038,
      );
    for (const z of [-0.747, 2.342]) p.box(aluminium, [s * 0.985, 1.65, z], [0.113, 2.23, 0.086]);
    for (let j = 0; j < 16; j++) p.box(m, [s * 1.02, 1.6, -0.66 + j * 0.193], [0.037, 1.97, 0.036]);
    p.add(
      label,
      new T.PlaneGeometry(1.8, 0.636).rotateY((s * Math.PI) / 2).translate(s * 1.044, 1.8, 0.812),
    );
    p.box(steel, [s * 0.46, 1.545, 2.377], [0.9, 1.866, 0.031]);
    p.box(m, [s * 0.46, 1.545, 2.397], [0.83, 1.77, 0.023]);
    p.box(aluminium, [s * 0.243, 1.576, 2.423], [0.046, 1.83, 0.035]);
    for (let j = 0; j < 3; j++)
      p.box(aluminium, [s * 0.886, 1.026 + j * 0.484, 2.428], [0.21, 0.072, 0.043]);
    p.box(blinker, [s * 0.862, 2.616, 2.391], [0.107, 0.059, 0.057]);
    p.box(trim, [s * 0.757, 0.437, 2.346], [0.4, 0.24, 0.1]);
    p.box(lampRed, [s * 0.757, 0.437, 2.402], [0.338, 0.12, 0.06]);
    p.box(blinker, [s * 0.937, 0.437, 2.404], [0.071, 0.12, 0.06]);
  }
  p.box(trim, [0, 0.25, 2.333], [2.02, 0.125, 0.22]);
  p.add(plate, new T.PlaneGeometry(0.44, 0.11).translate(0, 0.45, 2.392));
}
const steel = finish(0x425060, 0.4, 0.38);

// Build the rim once. Clones share geometry but keep independent wheel transforms.
function wheel() {
  const p = new Panels();
  for (const [mat, r, w] of [
    [rubber, 0.345, 0.247],
    [aluminium, 0.248, 0.259],
    [trim, 0.224, 0.272],
    [aluminium, 0.061, 0.294],
  ] as const)
    p.add(mat, new T.CylinderGeometry(r, r, w, 32).rotateZ(Math.PI / 2));
  for (const r of [0.278, 0.307])
    p.add(trim, new T.TorusGeometry(r, 0.003, 4, 32).rotateY(Math.PI / 2).translate(0.126, 0, 0));
  for (let i = 0; i < 10; i++) {
    const a = (i * Math.PI) / 5;
    const at = (r: number, t: number): [number, number, number] => [
      0.139,
      r * Math.cos(t),
      r * Math.sin(t),
    ];
    p.line(aluminium, [at(0.054, a), at(0.138, a + 0.096), at(0.226, a + 0.186)], 0.013);
    p.add(
      rubber,
      new T.SphereGeometry(0.008, 5, 4).translate(0.15, 0.046 * Math.cos(a), 0.046 * Math.sin(a)),
    );
  }
  return p.group();
}
const hub = wheel();
export function vehicle(kind: 'truck' | 'sedan', color = palette[0]) {
  const p = new Panels(),
    freight = kind === 'truck';
  const paint = new T.MeshPhysicalMaterial({
    color,
    metalness: 0.5,
    roughness: 0.275,
    clearcoat: 0.78,
    clearcoatRoughness: 0.166,
    side: T.DoubleSide,
  });
  if (freight) truck(p, paint);
  else saloon(p, paint);
  const root = p.group();
  root.add(contact());
  root.name = kind;
  const wheels: { tire: T.Group; z: number; s: number }[] = [];
  for (const s of [-1, 1])
    for (const z of [-1.404, 1.377]) {
      const tire = hub.clone();
      tire.position.set(s * (freight ? 0.884 : 0.852), 0.345, z);
      root.add(tire);
      wheels.push({ tire, z, s });
    }
  const brakeLamp = new T.Mesh(new T.BoxGeometry(0.57, 0.046, 0.052), lampRed);
  brakeLamp.position.set(0, freight ? 2.7 : 0.917, freight ? 2.393 : 2.157);
  brakeLamp.visible = false;
  root.add(brakeLamp);
  function update(distance: number, braking = false, steering = 0) {
    brakeLamp.visible = braking;
    for (const { tire, z, s } of wheels) {
      tire.rotation.set(
        -distance / 0.345,
        (s < 0 ? Math.PI : 0) - (z < 0 ? steering : 0),
        0,
        'YXZ',
      );
    }
  }
  update(0);
  return { root, paint, bounds: dimensions[kind], update };
}
