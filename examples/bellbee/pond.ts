import * as T from '@tide3d/three';
import { ParticleEmitter, StudioLighting, type Level, type Game } from '@tide3d/engine';
import { index, cells, layouts, directions, type Garden, type Cell, type Direction } from './garden';

const PI = Math.PI;
const BLOSSOM_LAYER = 3;
const REACH = 1.075;
const GOLD = 0xffdf67;
const MINT = 0x88ffda;
const CORAL = 0xff7e84;
const INK = 0x301f3d;
const IVORY = 0xfff5cf;

function point(cell: Cell, y = 0) {
  return new T.Vector3(cell.x - 3, y, cell.z - 2);
}

function group(parent: T.Object3D, x = 0, y = 0, z = 0) {
  const g = new T.Group();
  g.position.set(x, y, z);
  parent.add(g);
  return g;
}

// All instances within the pond borrow their geometry and finishes from this palette.
function palette(level: Level) {
  const ball = level.own(new T.SphereGeometry(1, 14, 10));
  const cube = level.own(new T.BoxGeometry());
  const drum = level.own(new T.CylinderGeometry(1, 1, 1, 16));
  const leaf = level.own(new T.CylinderGeometry(1, 0.94, 1, 18, 1, false, 0.16, PI * 2 - 0.32));
  const circle = level.own(new T.TorusGeometry(1, 0.013, 4, 64));
  const gem = level.own(new T.OctahedronGeometry());
  const finishes = new Map<string, T.Material>();
  function finish(color: number, glow = false) {
    const key = String(color) + (glow ? 'light' : '');
    let mat = finishes.get(key);
    if (!mat) {
      mat = level.own<T.Material>(glow
        ? new T.MeshBasicMaterial({ color })
        : new T.MeshStandardMaterial({ color, roughness: 0.76 }));
      finishes.set(key, mat);
    }
    return mat;
  }
  function shape(geo: T.BufferGeometry) {
    return (parent: T.Object3D, color: number, x: number, y: number, z: number,
            w: number, h: number, d: number, glow = false) => {
      const obj = new T.Mesh(geo, finish(color, glow));
      obj.position.set(x, y, z);
      obj.scale.set(w, h, d);
      obj.receiveShadow = !glow;
      obj.castShadow = !glow && w > 0.06;
      parent.add(obj);
      return obj;
    };
  }
  function ring(parent: T.Object3D, color: number, y: number, r: number) {
    const obj = shape(circle)(parent, color, 0, y, 0, r, r, r, true);
    obj.rotation.x = -PI / 2;
    return obj;
  }
  return { oval: shape(ball), box: shape(cube), cylinder: shape(drum), pad: shape(leaf),
    diamond: shape(gem), ring, finish };
}
type Paint = ReturnType<typeof palette>;

// Paint a quiet pool beneath the 3D scenery. The cool shallows and amber reflections
// are baked once. Small moving highlights, fish and reeds give the surface depth.
function water(level: Level) {
  const width = 320, height = 224;
  const data = new Uint8Array(width * height * 4);
  const lamps = [[-4.78, -1.22], [4.85, 0.65]];
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const x = 20 * ((i + 0.5) / width - 0.5);
      const z = 14 * (0.5 - (j + 0.5) / height);
      const wave = Math.sin(5.3 * x + 11 * z) + Math.sin(21 * z + Math.cos(x * 5));
      const shallow = Math.exp(-0.051 * x * x - 0.095 * z * z);
      let amber = 0;
      for (const [lx, lz] of lamps) {
        const dx = x - lx! + wave * 0.04, dz = z - lz! - 0.25;
        amber += Math.exp(-dx * dx * 2 - dz * dz * 1.3) * (0.83 + wave * 0.1);
      }
      const k = (j * width + i) * 4;
      data[k] = 11 + shallow * 7 + amber * 109;
      data[k + 1] = 24 + shallow * 72 + amber * 50 + wave * 1.6;
      data[k + 2] = 48 + shallow * 61 + amber * 9 + wave * 2;
      data[k + 3] = 255;
    }
  }
  const texture = level.own(new T.DataTexture(data, width, height, T.RGBAFormat));
  texture.colorSpace = T.SRGBColorSpace;
  texture.magFilter = T.LinearFilter;
  texture.minFilter = T.LinearFilter;
  texture.needsUpdate = true;
  const surface = new T.Mesh(level.own(new T.PlaneGeometry(20, 14)),
    level.own(new T.MeshBasicMaterial({ map: texture })));
  surface.rotation.x = -PI / 2;
  surface.position.y = -0.185;
  level.add(surface);
  return lamps;
}

function scenery(level: Level, p: Paint) {
  const root = group(level.root);
  const lamps = water(level);
  const motes: T.Object3D[] = [];
  const fish: T.Group[] = [];
  const tails: T.Group[] = [];
  const sparkles: T.Mesh[] = [];
  let seed = 7125;
  function random() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }
  for (const [lx, lz] of lamps) {
    const bank = group(root, lx!, -0.03, lz!);
    const side = lx! < 0 ? -1 : 1;
    for (let i = 0; i < 10; i++) {
      const a = i * 2.4;
      const distance = 0.45 + i * 0.071;
      const leaf = group(bank, distance * Math.sin(a) * 0.8 + side * 0.22, -0.084 + 0.004 * i,
        distance * Math.cos(a));
      leaf.rotation.y = i * 2;
      const s = 0.19 + 0.18 * random();
      p.pad(leaf, i % 2 ? 0x164657 : 0x235169, 0, 0, 0, s, 0.035, s);
      if (i % 3 === 0) {
        for (let n = 0; n < 5; n++) {
          const node = group(leaf);
          node.rotation.y = PI * 2 * n / 5;
          p.oval(node, 0x9c86cb, 0, 0.083, 0.086, 0.056, 0.045, 0.103).rotation.x = -0.4;
        }
        p.oval(leaf, GOLD, 0, 0.106, 0, 0.062, 0.04, 0.062, true);
      }
    }
    for (let i = 0; i < 15; i++) {
      const reed = group(bank, side * (0.53 + 0.64 * random()), -0.125, -0.95 + 1.7 * random());
      reed.rotation.z = side * (random() - 0.8);
      const h = 0.3 + 0.85 * random();
      p.diamond(reed, i % 3 ? 0x238678 : 0x47b774, 0, h / 2, 0, 0.065, h / 2, 0.045);
      if (i % 4 === 0) p.oval(reed, 0xe77549, 0, h, 0, 0.053, 0.16, 0.053);
    }
    const tower = group(bank);
    tower.rotation.y = side * 0.25;
    p.cylinder(tower, 0x2e405e, 0, 0, 0, 0.42, 0.28, 0.42);
    p.box(tower, 0x202b4c, 0, 0.24, 0, 0.39, 0.32, 0.39);
    p.box(tower, 0xb85c40, 0, 0.39, 0, 0.57, 0.08, 0.57);
    p.box(tower, 0xffbb4e, 0, 0.63, 0, 0.39, 0.42, 0.39, true);
    p.box(tower, 0xffec91, 0, 0.64, 0, 0.4, 0.21, 0.4, true);
    for (const x of [-0.207, 0.207]) for (const z of [-0.207, 0.207]) {
      p.box(tower, INK, x, 0.64, z, 0.046, 0.46, 0.046);
    }
    for (let j = 0; j < 3; j++) {
      const sideLength = 0.7 - j * 0.15;
      p.box(tower, j === 0 ? 0x20324b : 0x375474, 0, 0.89 + j * 0.09, 0, sideLength, 0.095, sideLength);
    }
    p.diamond(tower, GOLD, 0, 1.22, 0, 0.087, 0.14, 0.087, true);
    const light = new T.PointLight(0xff9f43, 1.6, 2.4, 2);
    light.position.y = 0.74;
    bank.add(light);
    for (let j = 0; j < 9; j++) {
      motes.push(p.diamond(bank, GOLD, random() * 2 - 1, 0.65,
        random() * 2 - 1, 0.018, 0.035, 0.018, true));
    }
    const koi = group(root);
    fish.push(koi);
    p.oval(koi, 0x58929e, 0, 0, 0, 0.12, 0.057, 0.32, true);
    p.oval(koi, 0xc45e49, 0, 0.033, 0.14, 0.097, 0.03, 0.12, true);
    p.oval(koi, 0xb56751, 0, 0.041, -0.093, 0.084, 0.018, 0.081, true);
    const tail = group(koi, 0, 0, -0.24);
    tails.push(tail);
    for (const f of [-1, 1]) {
      p.oval(tail, 0x49849a, 0.047 * f, 0, -0.085, 0.044, 0.018, 0.14, true).rotation.y = -f * 0.51;
      p.oval(koi, 0x49849a, f * 0.127, 0, 0.02, 0.049, 0.017, 0.106, true).rotation.y = -f * 0.84;
    }
  }
  for (let i = 0; i < 82; i++) {
    const x = random() * 15 - 7.5, z = random() * 8 - 4;
    const obj = p.oval(root, i % 4 === 0 ? 0x467886 : 0x356073, x, -0.158, z, 0.1, 0.005, 0.011, true);
    sparkles.push(obj);
  }
  return (time: number) => {
    motes.forEach((m, i) => {
      m.position.y = 0.63 + 0.36 * Math.sin(time * 1.5 + i * 2);
      m.visible = Math.sin(i * 17 + time * 2) > -0.5;
    });
    sparkles.forEach((m, i) => {
      m.scale.x = 0.071 + 0.065 * Math.sin(i * 7.81 + time * 1.43);
    });
    fish.forEach((k, i) => {
      const a = time * 0.37 + i * 3.3;
      const x = i ? 4.44 : -4.42;
      k.position.set(x + 0.72 * Math.sin(a), -0.099, (i ? -1.51 : 1.3) + 1.06 * Math.cos(a));
      k.rotation.y = Math.atan2(0.72 * Math.cos(a), -1.06 * Math.sin(a));
      tails[i]!.rotation.y = 0.51 * Math.sin(time * 6 + i);
    });
  };
}

function leafTemplate(p: Paint) {
  const g = new T.Group();
  p.pad(g, 0x15716a, 0, -0.105, 0, 0.463, 0.121, 0.463);
  p.pad(g, 0x67c78a, 0, -0.031, 0, 0.453, 0.048, 0.453);
  p.pad(g, 0x3bad77, 0, -0.004, 0, 0.432, 0.032, 0.432);
  for (const a of [-1.05, 1.05, 2.42, -2.42]) {
    const vein = group(g);
    vein.rotation.y = a;
    p.oval(vein, 0x74da87, 0, 0.014, 0.18, 0.013, 0.008, 0.17);
  }
  p.oval(g, 0xc2eaca, 0.16, 0.035, -0.23, 0.049, 0.034, 0.049);
  return g;
}

function lotus(parent: T.Object3D, p: Paint) {
  const root = group(parent);
  p.cylinder(root, 0x15344e, 0, -0.058, 0, 0.365, 0.145, 0.365);
  const rim = p.ring(root, 0x357677, 0.028, 0.42);
  const glow = p.ring(root, MINT, 0.05, 0.464);
  const flower = group(root);
  const heart = p.oval(flower, GOLD, 0, 0.279, 0, 0.17, 0.118, 0.17, true);
  const pollen = p.oval(flower, 0xf28c2e, 0, 0.378, 0, 0.091, 0.026, 0.091);
  const petals: T.Mesh[] = [];
  for (let i = 0; i < 6; i++) {
    const node = group(flower);
    node.rotation.y = i * PI / 3;
    p.oval(node, 0x238573, 0, 0.043, 0.197, 0.11, 0.044, 0.183);
    petals.push(p.oval(node, 0xff598c, 0, 0.25, 0.12, 0.113, 0.24, 0.105));
  }
  let amount = 0;
  let target = 0;
  function pose() {
    for (const petal of petals) {
      petal.rotation.x = amount * 1.34 - 0.21;
      petal.position.y = 0.277 - 0.073 * amount;
      petal.position.z = 0.111 + 0.147 * amount;
      petal.scale.x = 0.107 + 0.034 * amount;
      petal.scale.y = 0.249 - 0.033 * amount;
    }
    heart.visible = pollen.visible = amount > 0.37;
  }
  return {
    root,
    set(open: boolean, tapped: boolean, snap: boolean) {
      target = Number(open);
      if (snap) amount = target;
      glow.visible = tapped;
      glow.material = p.finish(open ? CORAL : MINT, true);
      rim.material = p.finish(open ? 0xffc45e : 0xaf486a, true);
      petals.forEach((petal, i) => {
        petal.material = p.finish(open ? IVORY : (i % 2 ? 0xe33c73 : 0xff6698));
      });
      pose();
    },
    tick(time: number) {
      if (amount !== target) {
        amount += Math.sign(target - amount) * Math.min(0.079, Math.abs(target - amount));
        pose();
      }
      flower.position.y = 0.024 * Math.sin(time * 2.2 + root.position.x);
      if (glow.visible) glow.scale.setScalar(0.461 + 0.021 * Math.sin(time * 6));
    },
  };
}

function bellbee(level: Level, p: Paint) {
  const anchor = level.register('bellbee', group(level.root), ['hero']);
  const body = group(anchor, 0, 0.43, 0);
  const wings: T.Mesh[] = [];
  // Face the two black eyes towards the elevated camera even on upward hops.
  const face = group(body);
  face.rotation.x = -0.58;
  p.oval(face, 0xffad25, 0, 0.015, -0.117, 0.287, 0.263, 0.351);
  p.oval(face, INK, 0, 0.015, -0.218, 0.291, 0.265, 0.119);
  p.oval(face, INK, 0, 0.015, -0.423, 0.142, 0.137, 0.081);
  p.oval(face, 0xffc734, 0, 0, 0.146, 0.32, 0.278, 0.257);
  p.oval(face, 0xffe19c, 0, -0.045, 0.294, 0.263, 0.20, 0.127);
  for (const side of [-1, 1]) {
    p.oval(face, INK, side * 0.12, 0.003, 0.40, 0.043, 0.062, 0.03, true);
    p.oval(face, IVORY, side * 0.12 - 0.006, 0.024, 0.426, 0.014, 0.018, 0.012, true);
    p.oval(face, 0xfa7a5e, side * 0.18, -0.066, 0.384, 0.044, 0.021, 0.014, true);
    p.oval(face, INK, side * 0.15, 0.264, 0.136, 0.019, 0.135, 0.019).rotation.z = -side * 0.5;
    p.oval(face, INK, side * 0.209, 0.368, 0.136, 0.046, 0.046, 0.046);
    wings.push(p.oval(face, 0xd4faff, side * 0.346, 0.13, -0.176, 0.207, 0.046, 0.139));
    p.oval(face, INK, side * 0.175, -0.211, 0.143, 0.061, 0.086, 0.058);
  }
  p.oval(face, INK, 0, -0.063, 0.418, 0.03, 0.019, 0.012, true);
  const bell = group(body, 0, -0.228, 0.212);
  p.oval(bell, 0xfd8b18, 0, 0, 0, 0.093, 0.114, 0.093);
  p.cylinder(bell, GOLD, 0, -0.054, 0, 0.124, 0.036, 0.124, true);
  p.oval(bell, INK, 0, -0.097, 0, 0.041, 0.035, 0.041);
  return { anchor, body, wings, bell };
}

export function makePond(game: Game<'physics'>, level: Level<'physics'>) {
  const light = level.own(new StudioLighting(game.scene, { radius: 7, intensity: 0.59 }));
  light.sun.position.set(-4, 9, 4);
  light.sun.intensity = 2.16;
  light.sky.intensity = 1.13;
  const p = palette(level);
  const animateShore = scenery(level, p);
  const petals = level.own(new ParticleEmitter(level.root, {
    seed: 99, size: 0.044, lifetime: 0.69, color: GOLD, speed: 0.91, gravity: -3.8, lift: 1.62,
  }));
  const drops = level.own(new ParticleEmitter(level.root, {
    seed: 42, size: 0.043, color: CORAL, lifetime: 0.47, speed: 0.85, lift: 0.95,
  }));
  const pads = new Map<number, T.Group>();
  const flowers = new Map<number, ReturnType<typeof lotus>>();
  const leaf = level.assets.prefab('leaf', () => leafTemplate(p));
  // Pool the union of all positions. A hidden bloom never participates in a ring.
  for (const map of layouts) {
    for (const c of cells(map, 'S.')) {
      if (pads.has(index(c))) continue;
      const pad = leaf.spawn(level);
      pad.position.copy(point(c));
      pad.rotation.y = 2.41 * index(c);
      pads.set(index(c), pad);
    }
    for (const c of cells(map, 'bo')) {
      if (flowers.has(index(c))) continue;
      const f = lotus(level.root, p);
      f.root.position.copy(point(c));
      level.register('lotus-' + index(c), f.root, ['lotus']);
      level.body(f.root, { type: 'static', queryLayer: BLOSSOM_LAYER, size: [0.18, 0.4, 0.18] });
      flowers.set(index(c), f);
    }
  }

  const bee = bellbee(level, p);
  const halo = group(level.root);
  const ring = p.ring(halo, GOLD, 0.074, REACH);
  const wave = p.ring(level.root, IVORY, 0, 1);
  wave.visible = false;
  const to = new T.Vector3(), start = new T.Vector3();
  let flight = 1, pulse = 1, dx = 0, dz = 0;
  let time = 0;
  let planted = false;

  function nearby(state: Garden) {
    const hits = game.physics.overlapSphere(point(state.bee), REACH, { mask: 1 << BLOSSOM_LAYER });
    return state.flowers.filter(f => hits.some(b => b.object === flowers.get(index(f))!.root));
  }

  function update(state: Garden, snap = false) {
    const targets = nearby(state);
    for (const f of state.flowers) {
      const plant = flowers.get(index(f))!;
      plant.root.visible = true;
      plant.set(f.open, state.phase === 'playing' && targets.includes(f), snap);
    }
    halo.visible = state.phase === 'playing';
    halo.position.copy(point(state.bee));
    ring.material = p.finish(targets.length > 0 ? GOLD : 0x91cabe, true);
    to.copy(halo.position);
    if (snap) {
      bee.anchor.position.copy(to);
      flight = 1;
      dx = dz = 0;
    } else if (bee.anchor.position.distanceToSquared(to) > 0.001) {
      start.copy(bee.anchor.position);
      flight = 0;
    }
  }

  function reset(state: Garden) {
    for (const pad of pads.values()) pad.visible = false;
    for (const flower of flowers.values()) flower.root.visible = false;
    for (const pad of state.pads) pads.get(index(pad))!.visible = true;
    petals.clear();
    drops.clear();
    pulse = 1;
    wave.visible = false;
    update(state, true);
  }

  function move(state: Garden, dir: Direction) {
    [dx, dz] = directions[dir];
    update(state);
  }

  function toll(state: Garden) {
    for (const f of state.history[state.history.length - 1]!.changed) {
      (f.open ? petals : drops).burst(point(f, 0.28), f.open ? 14 : 10);
    }
    if (state.phase === 'cleared' || state.phase === 'won') {
      for (const f of state.flowers) petals.burst(point(f, 0.45), 10);
    }
    pulse = 0;
    wave.position.copy(point(state.bee, 0.15));
    wave.visible = true;
    update(state);
  }

  function tick(state: Garden, delta: number) {
    if (!planted) {
      // Static queries become available after game.start publishes tick zero.
      update(state);
      planted = true;
    }
    time += delta;
    animateShore(time);
    petals.update(delta);
    drops.update(delta);
    for (const f of flowers.values()) if (f.root.visible) f.tick(time);
    if (pulse < 1) {
      pulse = Math.min(1, pulse + delta * 2.8);
      wave.scale.setScalar(0.2 + 1.06 * (1 - (1 - pulse) ** 2));
      wave.visible = pulse < 1;
    }
    bee.bell.rotation.z = Math.sin(pulse * PI * 4) * (1 - pulse);
    flight = Math.min(1, flight + delta * 8);
    if (flight < 1) bee.anchor.position.lerpVectors(start, to, flight * (2 - flight));
    else bee.anchor.position.copy(to);
    const hop = Math.sin(flight * PI);
    const rest = state.phase === 'lost' ? 0.315 : 0.469;
    bee.body.position.y = rest + 0.037 * Math.sin(time * 4.5) + hop * 0.18;
    bee.body.rotation.z = -0.32 * hop * dx;
    bee.body.rotation.x = 0.22 * hop * dz;
    bee.body.rotation.y = 0.25 * dx;
    bee.wings.forEach((w, i) => {
      w.rotation.z = (i ? 1 : -1) * (0.33 + 0.49 * Math.sin(time * 39));
    });
  }

  return { reset, nearby, update, move, toll, tick };
}
