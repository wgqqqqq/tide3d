import type { PortGuard } from './guard';
// Decorations react to NPC events. Only the controller moves the character.
import * as T from '@tide3d/three';
import type { Level, NPCEvent } from '@tide3d/engine';
import type { HuntEvent } from '@tide3d/engine/kits';

const cream = 0xfff8d0,
  navy = 0x1e2b4f,
  gold = 0xffbd30,
  jade = 0x007c74,
  mint = 0x67efbb,
  purple = 0x6733a6,
  red = 0xf24052;
const ball = new T.IcosahedronGeometry(1, 1);
const shard = new T.OctahedronGeometry(1);
const round = new T.CylinderGeometry(1, 1, 1, 12);
const cone = new T.CylinderGeometry(0, 1, 1, 8);
const palette = new Map<number, T.MeshStandardMaterial>();
function piece(
  root: T.Object3D,
  geo: T.BufferGeometry,
  color: number,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
) {
  if (!palette.has(color))
    palette.set(color, new T.MeshStandardMaterial({ color, flatShading: true, roughness: 1 }));
  const part = new T.Mesh(geo, palette.get(color)!);
  part.position.set(x, y, z);
  part.scale.set(w, h, d);
  root.add(part);
  return part;
}
function child(root: T.Object3D, x = 0, y = 0, z = 0) {
  const g = new T.Group();
  root.add(g);
  g.position.set(x, y, z);
  return g;
}
function badge(root: T.Object3D) {
  const star = child(root);
  for (let i = 0; i < 5; i++) {
    const arm = child(star);
    arm.rotation.z = i * Math.PI * 0.4;
    piece(arm, shard, gold, 0, 0.18, 0, 0.164, 0.31, 0.15);
  }
  piece(star, ball, cream, 0, 0, 0.05, 0.18, 0.18, 0.18);
  star.rotation.x = -0.62;
  return star;
}
export function harborCast(level: Level, player: T.Object3D) {
  const ranger = new T.Group();
  const body = child(ranger);
  piece(ranger, round, 0x639048, 0, 0.018, 0.02, 0.57, 0.018, 0.43);
  piece(body, round, jade, 0, 0.64, 0, 0.4, 0.59, 0.39);
  piece(body, round, gold, 0, 0.51, 0, 0.425, 0.091, 0.41);
  piece(body, ball, 0xffbd84, 0, 1.18, 0, 0.48, 0.45, 0.45);
  piece(body, round, mint, 0, 0.92, 0, 0.43, 0.12, 0.42);
  piece(body, ball, navy, 0, 1.28, -0.18, 0.52, 0.44, 0.44);
  for (const sign of [-1, 1]) {
    piece(body, ball, navy, 0.21 * sign, 0.19, 0, 0.16, 0.23, 0.23);
    piece(body, ball, navy, 0.17 * sign, 1.15, 0.413, 0.05, 0.084, 0.06);
    piece(body, ball, 0xffbd84, 0.45 * sign, 0.65, 0, 0.14, 0.17, 0.17);
  }
  piece(body, round, jade, 0, 1.45, 0, 0.66, 0.105, 0.61);
  piece(body, cone, jade, 0, 1.75, 0, 0.54, 0.58, 0.53).rotation.z = 0.14;
  piece(body, ball, gold, 0, 1.5, 0.48, 0.15, 0.15, 0.12);
  piece(body, shard, mint, -0.38, 1.84, 0, 0.105, 0.38, 0.1).rotation.z = 0.6;
  const spear = child(body, 0.48, 0.76, 0.12);
  piece(spear, round, 0x693d36, 0, 0.04, 0, 0.047, 1.48, 0.047);
  piece(spear, shard, mint, 0, 0.93, 0, 0.142, 0.31, 0.142);
  piece(spear, round, gold, 0, 0.67, 0, 0.103, 0.12, 0.103);
  const sign = child(ranger, 0, 2.6, 0);
  piece(sign, shard, navy, 0, 0, 0, 0.35, 0.54, 0.35);
  piece(sign, shard, gold, 0, 0.025, 0.045, 0.31, 0.49, 0.31);
  const medal = badge(player);
  medal.position.set(0.51, 1.8, 0.16);
  medal.scale.setScalar(0.65);
  const crab = level.register('reef.crab', new T.Group(), ['enemy']);
  level.add(crab);
  crab.position.set(3, 0, 1);
  piece(crab, round, 0x628844, 0, 0.037, 0.04, 0.98, 0.032, 0.61);
  const shell = child(crab);
  piece(shell, ball, purple, 0, 0.65, -0.17, 0.9, 0.74, 0.86);
  piece(shell, ball, 0xaa62da, 0, 0.97, -0.18, 0.7, 0.61, 0.71);
  piece(shell, cone, 0x68389f, 0.09, 1.38, -0.27, 0.51, 0.72, 0.52).rotation.z = -0.34;
  piece(shell, ball, red, 0, 0.52, 0.32, 0.82, 0.44, 0.57);
  const claws: T.Group[] = [];
  for (const s of [-1, 1]) {
    for (let i = 0; i < 3; i++)
      piece(
        shell,
        ball,
        red,
        s * (0.84 - 0.07 * i),
        0.246,
        i * 0.42 - 0.5,
        0.36,
        0.163,
        0.15,
      ).rotation.z = -s * 0.48;
    piece(shell, ball, cream, s * 0.292, 0.895, 0.65, 0.224, 0.25, 0.21);
    piece(shell, ball, navy, s * 0.292, 0.93, 0.82, 0.122, 0.158, 0.105);
    piece(shell, ball, cream, s * 0.292 - 0.025, 0.99, 0.926, 0.035, 0.037, 0.043);
    const claw = child(shell, s * 0.95, 0.59, 0.57);
    claws.push(claw);
    piece(claw, ball, 0xb52047, 0, 0, 0, 0.37, 0.36, 0.29);
    piece(claw, ball, red, 0.16 * s, 0.28, 0, 0.21, 0.36, 0.27).rotation.z = s * 0.28;
    piece(claw, ball, red, -0.17 * s, 0.216, 0.02, 0.164, 0.3, 0.23).rotation.z = s * 0.47;
  }
  const loot = badge(shell);
  loot.position.set(0, 1.67, 0.24);
  loot.scale.setScalar(0.71);
  const burst = child(level.root, 3, 1, 1);
  const sparks = Array.from({ length: 12 }, (_, i) =>
    piece(burst, shard, [cream, gold, mint][i % 3], 0, 0, 0, 0.085, 0.28, 0.085),
  );
  const star = badge(level.root);
  const from = new T.Vector3();
  let flight = 0;
  let impact = 0,
    helped = false,
    swing = 0;
  return {
    ranger,
    crab,
    event(e: NPCEvent | HuntEvent) {
      if (e.type === 'attack') {
        impact = 0.32;
        helped = !!e.assist;
        if (e.hit) swing = 0.26;
        if (e.assist) {
          from.copy(player.position);
          flight = 0.34;
        }
      }
    },
    animate(npc: PortGuard, t: number, dt: number) {
      impact = Math.max(0, impact - dt);
      swing = Math.max(0, swing - dt);
      medal.visible = !!npc.behavior.reward;
      sign.visible =
        npc.behavior.quest === 'available' ||
        npc.behavior.quest === 'ready' ||
        npc.behavior.quest === 'failed';
      sign.position.y = 2.57 + 0.13 * Math.sin(4 * t);
      sign.rotation.y = t * 1.8;
      body.position.y = npc.state === 'defeated' ? 0 : 0.055 * Math.abs(Math.sin(t * 7));
      body.rotation.z = npc.state === 'defeated' ? 0.87 : 0;
      spear.rotation.x = 0.26 + 1.26 * Math.sin((swing / 0.26) * Math.PI);
      shell.position.y = 0.044 * Math.sin(t * 4) + (helped ? 1 : 0.42) * impact;
      shell.rotation.z = impact * Math.sin(33 * t);
      claws.forEach(
        (claw, i) =>
          (claw.rotation.z = Math.sin(t * (npc.state === 'fighting' ? 11 : 3) + i) * 0.39),
      );
      flight = Math.max(0, flight - dt);
      star.visible = flight > 0;
      if (star.visible) {
        const u = 1 - flight / 0.34;
        star.position.copy(from).lerp(crab.position, u);
        star.position.y = 1.05 + 4.4 * u * (1 - u);
        star.rotation.z = u * 2 * Math.PI;
      }
      burst.visible = impact > 0;
      const spread = 1 - impact / 0.32;
      for (const [i, ray] of sparks.entries()) {
        const angle = (i * Math.PI) / 6;
        const d = spread * (helped ? 2.32 : 1.4);
        ray.position.set(
          Math.sin(angle) * d,
          Math.cos(angle) * d * 0.76,
          -Math.cos(angle) * d * 0.66,
        );
        ray.rotation.z = -angle;
      }
    },
  };
}

// The patrol owns horizontal movement. Only the costume, hit sparks and
// spell rings move locally, so visual effects never write simulation state.
export function westCrew(level: Level, player: T.Object3D) {
  const staff = child(player, -0.48, 0.9, 0);
  piece(staff, round, navy, 0, 0, 0, 0.055, 1.64, 0.055);
  piece(staff, round, gold, 0, 0.7, 0, 0.13, 0.16, 0.13);
  piece(staff, shard, 0x37edff, 0, 1, 0, 0.21, 0.41, 0.21);
  const crown = child(player, 0, 1.58, 0);
  piece(crown, round, gold, 0, 0, 0, 0.5, 0.19, 0.5);
  for (let i = 0; i < 6; i++)
    piece(
      crown,
      cone,
      gold,
      0.39 * Math.cos((i * Math.PI) / 3),
      0.21,
      0.39 * Math.sin((i * Math.PI) / 3),
      0.14,
      0.38,
      0.14,
    );

  function ally(z: number, coat: number) {
    const g = new T.Group();
    g.position.set(-3, 0, z);
    piece(g, round, navy, 0, 0.05, 0, 0.42, 0.09, 0.42);
    piece(g, cone, coat, 0, 0.66, 0, 0.58, 1.18, 0.54);
    piece(g, ball, cream, 0, 1.02, 0, 0.45, 0.43, 0.43);
    piece(g, ball, coat, 0, 1.28, -0.04, 0.55, 0.38, 0.53);
    piece(g, round, gold, 0, 1.21, 0, 0.58, 0.11, 0.55);
    for (const s of [-1, 1]) piece(g, ball, navy, s * 0.15, 1.02, 0.393, 0.048, 0.088, 0.055);
    if (z < 0) {
      piece(g, round, navy, -0.42, 0.7, 0.3, 0.06, 1.4, 0.06);
      piece(g, shard, mint, -0.42, 1.52, 0.3, 0.17, 0.45, 0.15);
      piece(g, ball, gold, 0.46, 0.65, 0.31, 0.41, 0.48, 0.12);
      piece(g, ball, coat, 0.46, 0.65, 0.36, 0.34, 0.41, 0.12);
    } else {
      piece(g, cone, coat, 0, 1.78, 0, 0.54, 0.97, 0.52).rotation.z = -0.18;
      piece(g, ball, mint, 0.55, 0.93, 0.35, 0.21, 0.21, 0.21);
    }
    return g;
  }
  function wisp(z: number, c: number) {
    const g = new T.Group();
    g.position.set(-17, 0, z);
    piece(g, round, navy, 0, 0.04, 0, 0.68, 0.05, 0.52);
    const body = child(g);
    piece(body, ball, c, 0, 1, 0, 0.95, 0.9, 0.86);
    piece(body, ball, navy, 0, 1.08, 0.46, 0.7, 0.54, 0.51);
    for (const s of [-1, 1]) {
      piece(body, ball, gold, s * 0.236, 1.22, 0.92, 0.09, 0.17, 0.09).rotation.z = s * -0.36;
      piece(body, cone, cream, s * 0.54, 1.74, -0.02, 0.22, 0.82, 0.23).rotation.z = s * -0.4;
      piece(body, shard, c, s * 1.02, 0.93, 0, 0.34, 0.62, 0.32).rotation.z = s * -0.6;
    }
    return { g, body };
  }
  const purpleMist = wisp(-1, purple),
    coralMist = wisp(2, red);
  const models = {
    reef: ally(-1, 0x009c92),
    sky: ally(1, 0x324fc8),
    violet: purpleMist.g,
    ember: coralMist.g,
  };
  const wave = child(level.root);
  const loop = new T.TorusGeometry(1, 0.036, 6, 32);
  for (const [i, c] of [0x47f6ff, cream].entries())
    piece(wave, loop, c, 0, 0.15 + i * 0.19, 0, 1 - i * 0.21, 1 - i * 0.21, 1).rotation.x =
      Math.PI / 2;
  const rays = Array.from({ length: 13 }, (_, i) => {
    const a = (i * 2 * Math.PI) / 13;
    return piece(
      wave,
      shard,
      i % 2 ? mint : gold,
      Math.sin(a),
      0.9,
      Math.cos(a),
      0.056,
      0.5,
      0.056,
    );
  });
  const bolts = new Map(
    Object.entries({ ...models, player }).map(([id, source]) => {
      const g = child(level.root);
      g.visible = false;
      const color = id === 'violet' || id === 'ember' ? 0xff6235 : 0x58ffeb;
      for (let i = 0; i < 4; i++) {
        const r = 0.18 - i * 0.035;
        piece(g, ball, i ? color : cream, 0, 0, -i * 0.23, r, r, r);
      }
      return [id, { g, source, start: new T.Vector3(), end: new T.Vector3(), time: 0 }];
    }),
  );
  const healing = child(level.root);
  for (const angle of [0, Math.PI / 2])
    piece(healing, new T.BoxGeometry(), 0x4cffad, 0, 0, 0, 0.86, 0.24, 0.18).rotation.z = angle;
  healing.rotation.x = -0.64;
  let healTime = 0;
  let timer = 0;
  const pulses = new Map<T.Object3D, number>();
  return {
    models,
    hit(from: string, target: string, heal = 0) {
      const obj = level.find(target)!;
      if (heal) {
        healing.position.copy(obj.position);
        healTime = 0.62;
      } else pulses.set(obj, 0.28);
      const bolt = bolts.get(from)!;
      bolt.start.copy(bolt.source.position);
      bolt.end.copy(obj.position);
      bolt.g.rotation.y = Math.atan2(bolt.end.x - bolt.start.x, bolt.end.z - bolt.start.z);
      bolt.time = 0.3;
      if (from === 'player') {
        wave.position.copy(obj.position);
        timer = 0.78;
      }
    },
    animate(t: number, dt: number, armed: boolean, crowned: boolean) {
      healTime = Math.max(0, healTime - dt);
      healing.visible = healTime > 0;
      healing.position.y = 3.25 - healTime * 1.9;
      staff.visible = armed;
      crown.visible = crowned;
      purpleMist.body.position.y = 0.17 + 0.16 * Math.sin(3 * t);
      coralMist.body.position.y = 0.16 + 0.15 * Math.cos(3 * t);
      for (const bolt of bolts.values()) {
        bolt.time = Math.max(0, bolt.time - dt);
        bolt.g.visible = bolt.time > 0;
        if (!bolt.time) continue;
        const k = 1 - bolt.time / 0.3;
        bolt.g.position.lerpVectors(bolt.start, bolt.end, k);
        bolt.g.position.y = 1.2 + Math.sin(k * Math.PI) * 0.7;
      }
      for (const [obj, d] of pulses) {
        const next = Math.max(0, d - dt);
        obj.scale.setScalar(1 + 0.19 * Math.sin(11 * next));
        if (next) pulses.set(obj, next);
        else pulses.delete(obj);
      }
      timer = Math.max(0, timer - dt);
      wave.visible = timer > 0;
      if (timer) {
        const k = 1 - timer / 0.78;
        wave.rotation.y = t * 3;
        wave.scale.set(0.76 + 2 * k, 1, 0.76 + 2 * k);
        rays.forEach((m, i) => (m.position.y = (1.2 + 0.8 * (i % 3)) * Math.sin(k * Math.PI)));
      }
    },
  };
}
