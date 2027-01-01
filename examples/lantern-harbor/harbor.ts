import * as T from '@tide3d/three';
import { deck, halfLength, quayZ } from './promenade';
import type { RoadGraph } from '@tide3d/engine/kits';
import {
  StaticCluster,
  StaticScatter,
  WorldPartition,
  streamPartition,
  type PartitionCell,
  type PartitionStream,
  type Level,
} from '@tide3d/engine';

const red = 0xe54c32,
  brass = 0xf6a638,
  cream = 0xffe5bf,
  ink = 0x22233d;
const timber = 0x874032,
  slate = 0x37415e,
  glow = 0xffdf85;
const cube = new T.BoxGeometry(),
  rock = new T.IcosahedronGeometry(1, 0);
const drum = new T.CylinderGeometry(1, 1, 1, 12);
const cone = new T.CylinderGeometry(0.02, 1, 1, 8);
const paints = new Map<number, T.Material>();

function part(
  parent: T.Object3D | StaticScatter | StaticCluster,
  color: number,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  geometry: T.BufferGeometry = cube,
) {
  if (!paints.has(color))
    paints.set(
      color,
      color === glow
        ? new T.MeshBasicMaterial({ color })
        : new T.MeshStandardMaterial({
            color,
            roughness: color === brass ? 0.32 : 0.78,
            metalness: color === brass ? 0.42 : 0,
          }),
    );
  const piece = new T.Mesh(geometry, paints.get(color));
  piece.position.set(x, y, z);
  piece.scale.set(w, h, d);
  piece.castShadow = color !== glow && y > -1 && z >= -13;
  piece.receiveShadow = color !== glow && z >= -13;
  parent.add(piece);
  return piece;
}

// A sky and its broken reflection, sharing a sun direction. No reflection pass.
function sunset(root: T.Group) {
  const clock = { value: 0 };
  const sun = new T.Vector3(-0.112, 0.031, -1).normalize();
  function surface(geometry: T.BufferGeometry, side: T.Side, body: string) {
    const material = new T.ShaderMaterial({
      side,
      uniforms: { t: clock, sun: { value: sun } },
      vertexShader: `varying vec3 world;
        void main(){world=(modelMatrix*vec4(position,1.)).xyz;
          gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader: `uniform float t;uniform vec3 sun; varying vec3 world;
        float rnd(vec2 p){return fract(sin(dot(p,vec2(13.17,85.33)))*1368.12);}
        float noise(vec2 p){
          vec2 f=fract(p), i=floor(p); f=f*f*(3.-2.*f);
          return mix(mix(rnd(i),rnd(i+vec2(1.,0.)),f.x),
                     mix(rnd(i+vec2(0.,1.)),rnd(i+1.),f.x),f.y);
        }
        void main(){
          vec3 ray=normalize(world-cameraPosition);
          ${body}
          gl_FragColor=vec4(color,1.);
        }`,
    });
    const mesh = new T.Mesh(geometry, material);
    root.add(mesh);
    return mesh;
  }
  surface(
    new T.SphereGeometry(135, 32, 12),
    T.BackSide,
    `
    float d=length(ray-sun);
    vec3 color=mix(vec3(1.,.36,.16),vec3(.21,.093,.37),smoothstep(-.015,.16,ray.y));
    float clouds=noise(ray.xy*vec2(7.,65.)+.025*t)+.38*noise(ray.xy*vec2(20.,180.));
    color=mix(color,vec3(.66,.19,.18),.62*smoothstep(.74,.91,clouds));
    color+=vec3(.85,.45,.065)*exp(-8.*d);
    color+=vec3(1.,.8,.51)*(1.-smoothstep(.042,.045,d));
  `,
  );
  const sea = surface(
    new T.PlaneGeometry(256, 224),
    T.FrontSide,
    `
    vec2 p=world.xz;
    float a=noise(p*vec2(.72,6.)+t*vec2(.32,.69));
    float b=noise(p*vec2(1.3,15.)-t*vec2(.11,1.55)+a);
    float wave=.64*a+.36*b;
    float horizon=1.-smoothstep(.07,.43,-ray.y);
    float gold=exp(-7.*abs(ray.x-sun.x+(wave-.5)*.35));
    vec3 color=mix(vec3(.006,.15,.21),vec3(.18,.12,.23),horizon);
    color+=vec3(.006,.16,.23)*smoothstep(.54,.85,wave);
    color+=gold*vec3(1.,.36,.12)*(.35+smoothstep(.48,.74,wave))*horizon;
    color+=smoothstep(.74,.87,wave)*vec3(.67,.46,.28);
  `,
  );
  sea.rotation.x = -Math.PI / 2;
  sea.position.set(0, -0.78, -32);
  return clock;
}

export function harbor(
  level: Level,
  roads: RoadGraph,
  stream = false,
  bakeColors = false,
  skipCells?: ReadonlySet<string>,
) {
  const clock = sunset(level.root);
  const decor = level.own(new StaticScatter(level.root, { cellSize: 160, bakeColors }));
  const light = new T.DirectionalLight(0xffae72, 3.1);
  light.position.set(-14, 14, -7);
  light.castShadow = true;
  light.shadow.mapSize.set(1024, 1024);
  Object.assign(light.shadow.camera, {
    left: -16,
    right: 16,
    bottom: -16,
    top: 16,
    near: 0.1,
    far: 50,
  });
  light.shadow.normalBias = 0.024;
  light.shadow.bias = -0.0005;
  level.add(new T.HemisphereLight(0xffeee8, 0xda9edb, 1.98), light);
  for (let i = 0; i < 33; i++) {
    const x = (i - 16) * 3.1;
    if (x > -12 && x < 2) continue;
    part(
      decor,
      i % 2 ? 0x6b4a69 : 0x885069,
      x,
      -1.8,
      -38 - (i % 3) * 5,
      6,
      2.5 + 1.75 * Math.cos(i * 1.42),
      5,
      rock,
    );
  }
  const districts = quays(level, stream, bakeColors, skipCells);
  // The unlit stripes identify the destination even from the other quay.
  for (let i = 0; i < 5; i++)
    part(
      decor,
      i % 2 ? red : cream,
      6,
      0.6 + i * 1.17,
      -10,
      1.15 - i * 0.097,
      1.17,
      1.15 - i * 0.097,
      drum,
    );
  part(decor, ink, 6, 5.9, -10, 1.09, 0.24, 1.09, drum);
  const lantern = part(level.root, slate, 6, 6.44, -10, 0.69, 1, 0.69, drum);
  const rays = new Uint8Array(64 * 64 * 4);
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 64; x++) {
      const brightness = Math.max(0, 1 - Math.hypot(x - 31.5, y - 31.5) / 32);
      rays.set([255, 255, 255, 255 * brightness ** 3], (y * 64 + x) * 4);
    }
  const map = level.own(new T.DataTexture(rays, 64, 64));
  map.needsUpdate = true;
  const halo = new T.Sprite(
    level.own(
      new T.SpriteMaterial({
        map,
        color: 0xffbb4a,
        blending: T.AdditiveBlending,
        depthWrite: false,
      }),
    ),
  );
  halo.position.set(6, 6.44, -9.24);
  halo.scale.set(6, 6, 1);
  halo.visible = false;
  level.add(halo);
  part(decor, red, 6, 7.26, -10, 1.03, 0.87, 1.03, cone);
  part(decor, ink, 6, 7.82, -10, 0.065, 0.75, 0.065);
  part(decor, brass, 6.37, 8, -10, 0.72, 0.31, 0.05);
  for (const [x, y, z] of [
    [-0.4, 6, -23],
    [1.8, 5.9, -26],
    [0.66, 7.4, -27],
    [-11, 5.2, -28],
  ]) {
    for (const sign of [-1, 1])
      part(decor, ink, x + 0.24 * sign, y, z, 0.55, 0.074, 0.13).rotation.z = 0.32 * sign;
  }
  // The same endpoints drive the road deck and the simulation.
  for (const [a, b] of roads.edges) {
    const u = roads.nodes[a],
      v = roads.nodes[b];
    const span = Math.hypot(v.x - u.x, v.z - u.z);
    const x = (u.x + v.x) / 2,
      z = (u.z + v.z) / 2;
    const heading = Math.atan2(u.z - v.z, v.x - u.x);
    part(decor, slate, x, -0.18, z, span + 2.65, 0.36, 2.65).rotation.y = heading;
    if (a === 0 || b === 3) {
      part(decor, timber, x, -0.34, 1.32, span, 0.38, 0.14);
      part(decor, cream, x, 0.03, 1.24, span, 0.06, 0.13);
      for (const dx of [-3, -1, 1, 3]) {
        part(decor, timber, x + dx, -0.32, 1.45, 0.15, 1.36, 0.15, drum);
        part(decor, brass, x + dx, 0.29, 1.45, 0.16, 0.09, 0.16, drum);
        part(decor, ink, x + dx + 0.38, -0.33, 1.49, 0.16, 0.14, 0.16, drum).rotation.x =
          Math.PI / 2;
      }
    }
    for (let i = 1; i < span; i++)
      part(
        decor,
        cream,
        u.x + ((v.x - u.x) * i) / span,
        0.009,
        u.z + ((v.z - u.z) * i) / span,
        0.44,
        0.012,
        0.066,
      ).rotation.y = heading;
  }
  for (const { x, z } of roads.nodes) {
    part(decor, timber, x, -0.7, z, 1.28, 1.14, 1.28, drum);
    part(decor, brass, x, -0.26, z, 1.31, 0.14, 1.31, drum);
  }
  // Inbound stripes indicate a closed lane. Vehicles already on the bridge may exit.
  const stripes = new T.Group();
  for (const sign of [-1, 1])
    for (let i = 0; i < 3; i++)
      part(
        stripes,
        i === 1 ? cream : red,
        sign * (2.7 - i * 0.25),
        0.025,
        -sign * 0.63,
        0.13,
        0.029,
        1.09,
      );
  level.add(stripes);
  const signals = [-1, 1].map((sign) => {
    for (const z of [-1.27, 1.27]) part(decor, red, sign * 3.23, 0.72, z, 0.17, 1.7, 0.17);
    const bulb = part(level.root, glow, sign * 3.23, 1.7, 1.27, 0.15, 0.22, 0.15, drum);
    part(decor, ink, sign * 3.23, 1.87, 1.27, 0.21, 0.1, 0.21, drum);
    return bulb;
  });
  for (const z of [-1.27, 1.27]) {
    part(decor, red, 0, 0.22, z, 6.64, 0.14, 0.11);
    for (let i = -5; i <= 5; i++) part(decor, timber, i * 0.54, 0.1, z, 0.06, 0.23, 0.07);
  }
  // The lower pedestrian quay stays clear of both the road and the player's pier.
  part(decor, timber, 0, deck - 0.09, quayZ, 2 * halfLength, 0.18, 1.24);
  for (const z of [quayZ - 0.57, quayZ + 0.57])
    part(decor, brass, 0, deck, z, 2 * halfLength, 0.025, 0.05);
  for (let x = -halfLength; x <= halfLength; x += 2) {
    part(decor, slate, x, deck - 0.35, quayZ, 0.15, 0.7, 1.29);
    part(decor, ink, x, deck, quayZ, 0.025, 0.012, 1.12);
  }
  for (const side of [-1, 1]) {
    const x = side * (halfLength + 1.6);
    part(decor, timber, x, deck - 0.27, quayZ, 3.2, 0.54, 3.2);
    part(decor, cream, x, deck + 0.84, quayZ, 2.1, 1.68, 2.1);
    part(decor, side < 0 ? red : 0x157884, x, deck + 2.1, quayZ, 2.05, 1.55, 2.05, cone);
    part(decor, glow, x, deck + 1.05, quayZ + 1.06, 1.36, 0.6, 0.04);
    part(decor, slate, x - side * 1.06, deck + 0.55, quayZ, 0.04, 1.1, 0.8);
  }
  for (let i = -28; i <= 28; i++) {
    const x = i * 0.43;
    part(decor, i % 3 ? 0xbd6743 : 0xab5337, x, -0.12, 4.7, 0.418, 0.24, 3.55);
    if (i % 6 === 0) {
      for (const z of [3.02, 6.33]) {
        part(decor, timber, x, -0.27, z, 0.14, 1.63, 0.14, drum);
        part(decor, brass, x, 0.4, z, 0.15, 0.12, 0.15, drum);
      }
    }
  }
  for (const x of [-6.2, 3.6, 9.7]) {
    part(decor, ink, x, 1.18, 3.1, 0.075, 2.36, 0.075, drum);
    part(decor, brass, x, 2.2, 3.1, 0.25, 0.13, 0.25, drum);
    part(decor, glow, x, 2.5, 3.1, 0.19, 0.53, 0.19, drum);
    part(decor, ink, x, 2.91, 3.1, 0.39, 0.35, 0.39, cone);
    const fill = new T.PointLight(0xff8e38, 8, 4);
    fill.position.set(x, 2.05, 3.4);
    level.add(fill);
  }
  decor.build();
  const stop = new T.MeshBasicMaterial({ color: 0xff3c22 });
  const proceed = new T.MeshBasicMaterial({ color: 0x79ffcb });
  const north = new T.Group();
  for (const side of [-1, 1]) {
    part(north, red, 3 * side, 0.44, -7, 0.17, 1.12, 2.5);
    part(north, cream, 3 * side, 0.52, -7, 0.2, 0.22, 2.5);
  }
  level.add(north);
  function animate(seconds: number, closed: boolean, lit: boolean, blocked: boolean) {
    north.visible = blocked;
    halo.visible = lit;
    lantern.material = paints.get(lit ? glow : slate)!;
    clock.value = seconds;
    stripes.visible = closed;
    for (const signal of signals) signal.material = closed ? stop : proceed;
  }
  return { ...districts, animate };
}

// A cell owns private drawing data. The shared paint library and procedural
// shape templates stay with the level, independent of residency.
function quays(
  level: Level,
  stream: boolean,
  bakeColors: boolean,
  skipCells?: ReadonlySet<string>,
) {
  const live = new Map<string, StaticCluster>();
  type Cell = PartitionCell<{ x: number; z: number }>;
  const manifest = {
    origin: [-6, -10] as const,
    cellSize: 12,
    near: 0,
    far: 1,
    items: [
      { x: -10, z: -7.6 },
      { x: -15, z: -9.8 },
      { x: -0.6, z: -9.99 },
      { x: 10.1, z: -9.6 },
      { x: 15.5, z: -7.5 },
    ],
  };
  function prepare(cell: Cell) {
    const cluster = new StaticCluster(level.root, { minSize: 0.36, bakeColors });
    // Build the detailed foundation only for the near view.
    const foundation = cell.detail === 'near' ? cluster.own(new T.IcosahedronGeometry(1, 1)) : rock;
    const walls = cell.detail === 'near' ? cluster.own(new T.BoxGeometry()) : cube;
    try {
      for (const { x, z } of cell.items) {
        if (skipCells?.has(cell.key) && Math.abs(x) < 12) continue;
        part(cluster, slate, x, -0.62, z, 4.65, 1.23, 3.6, foundation);
        for (const sign of [-1, 1]) {
          const a = x + sign * 1.28;
          part(cluster, cream, a, 1, z, 2.39, 1.98, 2.2, walls);
          for (const side of [-1, 1]) {
            part(
              cluster,
              sign < 0 ? red : ink,
              a + side * 0.66,
              2.26,
              z,
              1.64,
              0.23,
              2.69,
              walls,
            ).rotation.z = -0.53 * side;
            part(cluster, glow, a + side * 0.66, 1.04, z + 1.105, 0.39, 0.56, 0.04, walls);
          }
          part(cluster, timber, a, 0.61, z + 1.12, 0.58, 1.27, 0.06, walls);
          part(cluster, slate, a + 0.8, 2.69, z - 0.5, 0.32, 1, 0.37, walls);
          for (let j = 0; j < 3; j++)
            part(
              cluster,
              0x15495a,
              a + sign * 1.91,
              1.11 + j * 0.89,
              z - 1.45,
              0.96 - j * 0.28,
              2.26,
              0.96 - j * 0.28,
              cone,
            );
        }
      }
      return cluster;
    } catch (error) {
      cluster.dispose();
      throw error;
    }
  }
  function attach(cell: Cell, cluster: StaticCluster) {
    cluster.build(cell.detail);
    // New representations are staged before the previous tier is retired.
    const id = cell.key + ':' + cell.detail;
    live.set(id, cluster);
    return {
      dispose() {
        live.delete(id);
        if (!stream) cluster.dispose();
      },
    };
  }
  const grid = level.own<PartitionStream | WorldPartition<Cell['items'][number]>>(
    stream
      ? streamPartition({
          ...manifest,
          concurrency: 2,
          budgetBytes: 192 * 1024,
          // Reservation estimates include staging. The stream owns prepared clusters.
          bytes: (cell) => (cell.detail === 'near' ? 64 : 16) * 1024,
          async load(cell, request) {
            await Promise.resolve();
            if (request.cancelled) throw Error('Cancelled');
            return prepare(cell);
          },
          mount: attach,
        })
      : new WorldPartition({ ...manifest, mount: (cell) => attach(cell, prepare(cell)) }),
  );
  return {
    grid,
    resident(key: string) {
      return live.has(key + ':near') || live.has(key + ':far');
    },
    inspect() {
      return { ...grid.stats, clusters: [...live].map(([id, c]) => ({ id, ...c.snapshot() })) };
    },
  };
}

export function van(color: number) {
  const g = new T.Group();
  part(g, ink, 0, 0.26, 0, 0.84, 0.24, 1.97);
  part(g, color, 0, 0.63, -0.63, 0.88, 0.83, 0.74);
  part(g, slate, 0, 0.8, -0.73, 0.9, 0.32, 0.6);
  part(g, cream, 0, 1.014, -0.64, 0.95, 0.11, 0.83);
  part(g, brass, 0, 0.65, 0.37, 0.42, 1.16, 0.42, drum).rotation.x = Math.PI / 2;
  for (const sign of [-1, 1]) {
    part(g, cream, 0, 0.65, 0.37 + sign * 0.34, 0.435, 0.099, 0.435, drum).rotation.x = Math.PI / 2;
    part(g, glow, sign * 0.29, 0.41, -1.01, 0.18, 0.13, 0.04);
    for (const z of [-0.61, 0.68])
      part(g, ink, sign * 0.42, 0.22, z, 0.216, 0.15, 0.216, drum).rotation.z = Math.PI / 2;
  }
  return g;
}
