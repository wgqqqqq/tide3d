// Immutable art shared by all three entrants. No movement, input or persistence.
import * as T from '@tide3d/three';
import { Game, physics, ui, GamePanel } from '@tide3d/engine';
import {
  ball,
  beam,
  box,
  cone,
  crystal,
  drum,
  group,
  lamp,
  luminous,
  place,
  rng,
  shape,
  tau,
  batch,
} from '../polar-greenhouse/art';

const ink = 0x183844,
  iron = 0x38576a,
  brass = 0xf4aa40,
  glaze = 0xfff2cf,
  vermilion = 0xe4532d,
  mint = 0x49d8be;
const green = luminous(0x54ffcf, 1.4),
  warm = luminous(0xffcf74, 1.5);
const fixed = (s: T.Object3D) => group(s);

function coast(scene: T.Scene) {
  const g = fixed(scene),
    random = rng(422);
  scene.background = new T.Color(0xffdbaf);
  scene.fog = new T.Fog(0xffdfbf, 13, 64);
  // Layered warm sky behind distant headlands.
  const pos: number[] = [],
    colors: number[] = [];
  for (const [y, hue] of [
    [-35, 0xffdaa4],
    [2, 0xffd598],
    [8, 0xfc9f73],
    [20, 0x83cbd5],
    [40, 0x71aac7],
  ]) {
    for (const x of [-80, 80]) {
      pos.push(x, y, -50);
      colors.push(...new T.Color(hue).toArray());
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
  geo.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4, 4, 5, 6, 5, 7, 6, 6, 7, 8, 7, 9, 8]);
  shape(scene, geo, new T.MeshBasicMaterial({ vertexColors: true, fog: false }), 0, 0, 0);
  shape(
    scene,
    new T.CircleGeometry(2.55, 52),
    new T.MeshBasicMaterial({ color: 0xfff1b6, fog: false }),
    -6.8,
    3.35,
    -37,
  );
  box(g, 0x369ca6, 0, -1.69, -15, 150, 0.15, 90);
  for (let i = 0; i < 225; i++) {
    const x = (random() - 0.5) * 43,
      z = -random() * 27 - 1;
    const hot = Math.abs(x + 2.8) < random() * 2;
    box(
      g,
      hot ? 0xfed695 : 0x48bfc1,
      x,
      -1.597,
      z,
      0.22 + random() * 1.42,
      0.013,
      0.03 + random() * 0.11,
    );
  }
  for (let i = 0; i < 26; i++) {
    const x = (random() - 0.5) * 58,
      z = -29 - random() * 13,
      h = 2.3 + random() * 5;
    if (x > -11 && x < -1) continue;
    shape(g, cone, 0x638599, x, -1.9, z, 4, h * 1.6, 5);
  }
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 17; i++) {
      const x = sign * (6 + random() * 11),
        z = -4 - random() * 19;
      const y = 1.1 + random() * 2.6;
      shape(g, crystal, 0x43737c, x, -1.96, z, 2.5, y, 2.1);
      for (let j = 0; j < 4; j++) {
        const h = 0.35 + random() * 0.6;
        shape(
          g,
          cone,
          0x295655,
          x + random() - 0.5,
          y * 0.76 - 2.04 + h * 0.72,
          z + random() - 0.5,
          h * 0.32,
          h * 1.9,
          h * 0.32,
        );
      }
    }
  }
  const tower = group(g, -5.4, -0.19, -10.3);
  tower.scale.setScalar(0.72);
  shape(tower, crystal, 0x354e5b, 0, -1.74, 0, 2.55, 2.25, 2.15);
  drum(tower, glaze, 0, 1.37, 0, 0.62, 3.03);
  for (const y of [0.7, 2.12]) drum(tower, vermilion, 0, y, 0, 0.63, 0.6);
  drum(tower, ink, 0, 2.98, 0, 0.91, 0.18);
  drum(tower, warm, 0, 3.44, 0, 0.5, 0.75);
  for (const x of [-0.42, 0.42]) box(tower, ink, x, 3.44, 0.27, 0.07, 0.76, 0.08);
  shape(tower, cone, vermilion, 0, 4.08, 0, 0.84, 0.61, 0.84);
  for (let i = 0; i < 5; i++) {
    const x = i * 1.01 - 1.55,
      y = 2.25 + random() * 1.35,
      z = -8 - random() * 5;
    for (const sign of [-1, 1]) beam(g, ink, [x, y, z], [x + sign * 0.22, y + 0.11, z], 0.037);
  }
  // Deck fittings and rope rail, leaving the full interaction lane clear.
  for (let i = -12; i <= 12; i++) {
    box(g, i % 2 ? 0xb27a4b : 0xd59c63, i * 0.55, -0.085, 0, 0.534, 0.16, 4.35);
    for (const z of [-1.62, 1.86]) drum(g, iron, i * 0.55, 0.001, z, 0.028, 0.014);
  }
  for (const z of [-2.1, 2.12]) box(g, ink, 0, -0.21, z, 14, 0.36, 0.18);
  for (let i = -3; i <= 3; i++) {
    const x = i * 2;
    drum(g, ink, x, 0.4, -2.04, 0.071, 0.8);
    drum(g, brass, x, 0.81, -2.04, 0.09, 0.11);
    if (i === 3) break;
    for (let k = 0; k < 6; k++) {
      const p = (n: number) => [x + n / 3, 0.7 - 0.2 * Math.sin((n * Math.PI) / 6), -2.04];
      beam(g, ink, p(k), p(k + 1), 0.028);
    }
  }
  for (const end of [-1, 1]) {
    const pile = group(g, end * 4.33, 0.03, -0.65);
    for (let i = 0; i < 3; i++) {
      const c = group(pile, (i % 2) * 0.81 - 0.34, Math.floor(i / 2) * 0.76 + 0.36, 0);
      c.rotation.y = i * 0.12;
      box(c, 0xad6733, 0, 0, 0, 0.73, 0.71, 0.72);
      for (const k of [-1, 1]) {
        box(c, 0xf6c178, k * 0.32, 0, 0.367, 0.06, 0.72, 0.07);
        beam(c, 0xf3b86d, [-0.31, k * 0.32, 0.367], [0.31, -k * 0.32, 0.367], 0.055);
      }
    }
  }
  for (let i = 0; i < 7; i++) box(g, glaze, -2.9 + i * 0.52, 0.012, 1.19, 0.28, 0.014, 0.047);
  batch(g);
}

function machine(wall: T.Group) {
  const g = fixed(wall);
  box(g, ink, 0, -0.91, 0, 1.25, 0.18, 1.38);
  box(g, iron, 0, -0.04, 0, 1, 1.64, 1.09);
  for (const k of [-1, 1]) {
    box(g, brass, k * 0.46, 0, 0.53, 0.1, 1.62, 0.15);
    for (let i = 0; i < 3; i++) box(g, ink, k * 0.53, -0.45 + 0.13 * i, 0, 0.08, 0.06, 0.76);
  }
  box(g, ink, 0, 0.87, 0, 1.25, 0.21, 1.28);
  box(g, brass, 0, 1.03, 0, 1.09, 0.14, 1.17);
  for (let j = 0; j < 4; j++) box(g, ink, 0, -0.63 + j * 0.077, 0.56, 0.63, 0.035, 0.06);
  for (const x of [-0.25, 0, 0.25]) drum(g, ink, x, 1.42, 0, 0.076, 0.75);
  drum(g, ink, 0, 1.18, 0, 0.45, 0.18);
  drum(g, ink, 0, 1.89, 0, 0.41, 0.12);
  shape(g, cone, vermilion, 0, 2.09, 0, 0.46, 0.32, 0.46);
  drum(g, ink, 0, 2.33, 0, 0.034, 0.32);
  ball(g, brass, 0, 2.52, 0, 0.08);
  for (let i = 0; i < 3; i++) {
    const part = group(g, 0, 0.24, 0.572 + i * 0.051);
    part.rotation.x = Math.PI * 0.5;
    drum(part, [glaze, ink, iron][i], 0, 0, 0, 0.36 - i * 0.053, 0.07);
  }
  const signal = group(wall, 0, 0.24, 0.71);
  box(signal, green, 0, 0, 0, 0.085, 0.34, 0.05);
  box(signal, green, 0, 0, 0, 0.34, 0.085, 0.05);
  const off = box(wall, warm, 0, 0.24, 0.71, 0.32, 0.08, 0.05);
  const lens = drum(wall, 0x793f32, 0, 1.55, 0, 0.31, 0.54);
  const glow = lamp(wall, 0x35ffcd, -0.25, 1.6, 0.28, 0, 4.8);
  batch(g);
  return (lit: boolean) => {
    signal.visible = lit;
    off.visible = !lit;
    lens.material = lit ? green : lensDark;
    glow.intensity = lit ? 16 : 0;
  };
}
const lensDark = new T.MeshLambertMaterial({ color: 0x753e32 });

function keeper(actor: T.Group) {
  const child = group(actor);
  for (const k of [-1, 1]) {
    box(child, ink, 0.145 * k, -0.737, 0.038, 0.248, 0.299, 0.32);
    ball(child, iron, 0.145 * k, -0.837, 0.11, 0.145, 0.063, 0.18);
    ball(child, brass, 0.32 * k, -0.238, 0, 0.112, 0.238, 0.137);
    ball(child, ink, 0.344 * k, -0.43, 0.033, 0.105, 0.113, 0.111);
    drum(child, vermilion, 0.13 * k, -0.555, 0, 0.116, 0.28);
  }
  box(child, vermilion, 0, -0.09, -0.205, 0.66, 0.64, 0.32);
  drum(child, brass, 0, -0.222, 0, 0.286, 0.575);
  drum(child, glaze, 0, -0.325, 0, 0.292, 0.09);
  drum(child, vermilion, 0, 0.083, 0, 0.318, 0.11);
  ball(child, brass, 0, 0.407, 0, 0.406, 0.409, 0.396);
  ball(child, ink, 0, 0.405, 0.15, 0.389, 0.283, 0.313);
  for (const k of [-1, 1]) ball(child, green, 0.113 * k, 0.409, 0.45, 0.032, 0.071, 0.027);
  drum(child, ink, -0.286, 0.7, -0.09, 0.021, 0.348);
  ball(child, vermilion, -0.286, 0.886, -0.09, 0.054);
  child.rotation.y = 0.47;
}

export interface Reading {
  x: number;
  lit: boolean;
  cells: number;
  uses: number;
}
function interfacePanels(game: Game<'ui'>) {
  function panel(x: number, y: number, w: number, h: number) {
    const p = new GamePanel(w, h);
    game.ui.mount(p, { x: x / 1280, y: y / 800, width: w / 1280, height: h / 800 });
    return p;
  }
  const text = (p: GamePanel, t: string, x: number, y: number, size: number, color = glaze) =>
    p.text(t, x, y, { size, color });
  const sign = panel(32, 30, 288, 74),
    status = panel(991, 30, 257, 74),
    help = panel(293, 702, 694, 68);
  sign.rect(0, 0, 288, 74, ink).rect(0, 0, 6, 74, brass);
  text(sign, '雾岬中继站', 24, 13, 24);
  text(sign, 'CAPE  /  07     海岸通信网', 25, 46, 13, 0xa1d8d1);
  let last = '';
  return (s: Reading) => {
    const near = s.x >= 0.63;
    const key = [near, s.lit, s.cells, s.uses].join('/');
    if (key === last) return;
    last = key;
    const accent = s.lit ? mint : brass;
    status.clear().rect(0, 0, 257, 74, ink);
    status.rect(20, 22, 29, 17, glaze).rect(49, 27, 4, 7, glaze).rect(23, 25, 23, 11, ink);
    if (s.cells > 0) status.rect(25, 27, 19, 7, mint);
    text(status, '电池  ' + s.cells, 62, 18, 18);
    text(status, s.lit ? '已接通' : '待供电', 164, 15, 20, accent);
    text(status, '启动次数  ' + s.uses, 163, 44, 13, 0xc2dacf);
    help.clear().rect(0, 0, 694, 68, ink).rect(0, 0, 5, 68, accent);
    text(help, s.lit ? '航标已点亮' : near ? '按 E 接通航标' : '向右靠近设备', 22, 12, 19, accent);
    text(help, s.lit ? '信号已恢复' : near ? '消耗一块电池' : '沿甲板标线前进', 22, 39, 14);
    for (const [i, button] of ['A', 'D', 'E', 'P', 'R'].entries()) {
      const x = [210, 295, 380, 487, 590][i];
      help.rect(x, 18, 32, 32, i === 2 && near && !s.lit ? brass : iron);
      text(help, button, x + 10, 23, 17, i === 2 && near && !s.lit ? ink : glaze);
      text(help, ['左', '右', '交互', '保存', '重开'][i], x + 40, 24, 16);
    }
  };
}
export function relay() {
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(39, 1.6, 0.1, 100);
  camera.position.set(0.1, 3.5, 8.25);
  camera.lookAt(0.1, 1.24, 0);
  const game = new Game({
    systems: [physics, ui],
    scene,
    camera,
    saveKey: 'relay.23.v2',
    keys: { KeyA: 'left', KeyD: 'right', KeyP: 'save', KeyE: 'use', KeyR: 'reset' },
  });
  scene.add(new T.HemisphereLight(0xd3f6ff, 0xfdd6ad, 1.23));
  const fill = place(scene, new T.DirectionalLight(0xb3d4ff, 0.79), 5, 3, 6);
  const sun = place(group(scene), new T.DirectionalLight(0xffe3ae, 2.47), -7, 8, -4.8);
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -7, right: 7, top: 6, bottom: -6, near: 0.2, far: 33 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0005;
  coast(scene);
  const player = group(scene, -2, 0.9, 0.42);
  const deck = group(scene, 0, -0.5, 0),
    wall = group(scene, 1.5, 1, 0.42),
    stop = group(scene, -4.5, 1, 0.42);
  keeper(player);
  const light = machine(wall),
    render = interfacePanels(game);
  const show = (s: Reading) => {
    light(s.lit);
    render(s);
    scene.userData.trial = { x: s.x, lit: s.lit, cells: s.cells, uses: s.uses };
  };
  return { game, player, sun, fill, deck, wall, stop, show };
}
