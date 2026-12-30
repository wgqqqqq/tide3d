import * as T from '@tide3d/three';
import type { Game, Level, GameModel } from '@tide3d/engine';
import type { TradeStats, TradeCarrierStats } from '@tide3d/engine/kits';
import { HarbourBoard } from '../nightport/board';
import { amber, aqua, box, glow, ink, ochre, white, windows, red } from '../nightport/port';
import { HarborPass, harborSky } from '../nightport/tide';

const violet = glow(0xbd82ff, 3),
  ice = glow(0xc0ebff, 1.3),
  coral = new T.MeshStandardMaterial({ color: 0xca3147 }),
  jade = new T.MeshStandardMaterial({ color: 0x148699 }),
  navy = new T.MeshStandardMaterial({ color: 0x28274d });
const round = new T.CylinderGeometry(0.5, 0.5, 1, 24),
  point = new T.CylinderGeometry(0.04, 0.5, 1, 16),
  prism = new T.CylinderGeometry(0.5, 0.38, 1, 7),
  bulb = new T.SphereGeometry(0.5, 12, 8);
const docks: Record<string, T.Vector3> = {
  port: new T.Vector3(0, 0, -20),
  yard: new T.Vector3(-10.2, 0, -3.2),
  mill: new T.Vector3(10.2, 0, -3.2),
};
function group(root: T.Object3D, x = 0, y = 0, z = 0) {
  const g = new T.Group();
  g.position.set(x, y, z);
  root.add(g);
  return g;
}
function pole(
  g: T.Object3D,
  m: T.Material,
  y: number,
  d: number,
  h: number,
  geo: T.BufferGeometry = round,
) {
  return box(g, m, 0, y, 0, d, h, d, geo);
}

// Ports share the same storage design. The left smelter and right turbine
// have different silhouettes so they are readable even in the shipping view.
function island(scene: T.Scene, x: number, z: number, side: number) {
  const g = group(scene, x, 0, z),
    color = side < 0 ? amber : side > 0 ? aqua : violet;
  pole(g, navy, 0.22, 10.9, 1.8, prism);
  pole(g, color, 0.31, 11.1, 0.085, prism);
  pole(g, ink, 1.04, 10.7, 0.43, prism);
  pole(g, white, 1.28, 10.23, 0.13, prism);
  for (let i = 0; i < 31; i++) {
    const a = i * 2.4,
      r = 4.9 + 0.75 * Math.cos(12.5 * a);
    const rock = box(
      g,
      i % 2 ? ink : navy,
      r * Math.sin(a),
      0.21,
      r * Math.cos(a),
      0.96,
      0.5 + 0.7 * (i % 4),
      1.3,
      prism,
    );
    rock.rotation.y = a;
  }
  for (let i = 0; i < 5; i++) {
    const y = 2 + ((i * 7) % 3),
      v = (i - 2) * 1.61;
    box(g, windows[i % 3], v, 1.3 + y * 0.5, -2.2, 1.65, y, 2.36);
    box(g, navy, v, 1.35 + y, -2.2, 1.79, 0.23, 2.6);
    box(g, color, v, 1.29 + y, -0.97, 1.65, 0.09, 0.11);
  }
  const dock = group(g, 0, 0.58, 2.9);
  dock.rotation.y = -side * 0.83;
  box(dock, ink, 0, 0, 1.26, 5.8, 0.78, 3.5);
  for (let i = 0; i < 13; i++) box(dock, white, (i - 6) * 0.415, 0.44, 1.3, 0.39, 0.13, 3.52);
  for (const sign of [-1, 1]) {
    for (let j = 0; j < 3; j++) {
      const p = sign * 2.7,
        d = 0.04 + 1.39 * j;
      box(dock, ink, p, 0.15, d, 0.42, 1.6, 0.42, round);
      box(dock, color, p, 0.85, d, 0.445, 0.12, 0.445, round);
    }
    box(dock, color, sign * 1.33, 0.17, 3.03, 2.32, 0.08, 0.08);
  }
  const cargo = group(dock);
  for (let i = 0; i < 8; i++) {
    const X = ((i % 4) - 1.5) * 1.05,
      Y = 0.94 + Math.floor(i / 4) * 0.91;
    box(cargo, side === 1 ? jade : side === -1 ? ochre : coral, X, Y, 1.62, 0.99, 0.85, 1.9);
    box(cargo, white, X, Y, 1.9, 1.02, 0.89, 0.22);
    box(cargo, color, X, Y + 0.11, 2.58, 0.46, 0.22, 0.04);
  }
  const rotor = group(g);
  if (side) {
    const sign = group(g, -side * 1.72, 5.1, 0.55);
    sign.rotation.y = -side * 0.37;
    box(sign, ink, 0, 0, 0, 2.9, 3.34, 0.61);
    for (const edge of [-1, 1]) {
      box(sign, color, 0, 1.58 * edge, 0.32, 2.9, 0.11, 0.11);
      box(sign, color, 1.35 * edge, 0, 0.32, 0.11, 3.25, 0.11);
    }
    const glyph =
      side < 0 ? ['010', '101', '111', '101', '101'] : ['110', '101', '101', '101', '110'];
    glyph.forEach((row, j) =>
      [...row].forEach((v, i) => {
        if (v === '1') box(sign, color, (i - 1) * 0.56, 1 - j * 0.5, 0.4, 0.5, 0.46, 0.11);
      }),
    );
    for (const p of [-1, 1]) box(sign, ink, p, -2.6, 0, 0.24, 2, 0.32);
    if (side < 0) {
      for (let i = 0; i < 3; i++) {
        const stack = group(g, -2.92 + i * 1.36, 1.3, 0),
          h = 7.1 - i;
        pole(stack, coral, h / 2, 1.14, h);
        for (const f of [0.4, 0.78]) pole(stack, white, f * h, 1.21, 0.5);
        pole(stack, navy, h, 1.28, 0.39);
        pole(stack, amber, h + 0.11, 1.3, 0.1);
        pole(stack, ink, h + 0.25, 1, 0.14);
      }
    } else {
      rotor.position.set(1.37, 7.6, 0.33);
      box(g, white, 1.37, 4.32, -0.22, 0.43, 6.8, 0.43, round);
      box(rotor, ice, 0, 0, 0, 0.71, 0.71, 0.71, bulb);
      for (let j = 0; j < 3; j++) {
        const blade = group(rotor);
        blade.rotation.z = (j * 2 * Math.PI) / 3;
        box(blade, white, 0.1, 1.68, 0, 0.32, 3.06, 0.22, point);
        box(blade, aqua, -0.07, 2.1, 0.04, 0.055, 1.6, 0.085);
      }
    }
  } else {
    // Centre island. The rotating lantern marks the outbound channel.
    const tower = group(g, 0, 1, 0);
    for (let i = 0; i < 6; i++)
      pole(tower, i % 2 ? white : coral, 1.1 + i * 1.34, 3.5 - i * 0.26, 1.4);
    pole(tower, ink, 8.3, 3.8, 0.39);
    pole(tower, amber, 8.53, 3.78, 0.08);
    pole(tower, ice, 9.32, 2.3, 1.45);
    pole(tower, ink, 10.14, 3.44, 0.28);
    pole(tower, ochre, 10.87, 3.3, 1.32, point);
    pole(tower, white, 12.1, 0.15, 1.35);
    pole(tower, red, 12.84, 0.29, 0.34, bulb);
    rotor.position.y = 10.34;
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      box(rotor, navy, 1.16 * Math.cos(a), 0, 1.16 * Math.sin(a), 0.1, 1.62, 0.1);
    }
    for (const d of [-1, 1]) {
      const signal = group(g, d * 3.7, 1, -0.24);
      pole(signal, navy, 2.51, 0.34, 5);
      pole(signal, violet, 5, 0.45, 0.89);
    }
  }
  return (stock: number, priority: boolean, time: number) => {
    rotor.rotation[side ? 'z' : 'y'] = time * 0.8;
    cargo.children.forEach((node, i) => {
      node.visible = i < stock * 3;
    });
    dock.scale.y = priority ? 1.18 : 1;
  };
}

function tug(scene: T.Scene, id: number) {
  const boat = group(scene),
    hold = group(boat),
    wake = group(boat);
  const tint = [jade, coral, ochre][id];
  const navigation = [aqua, red, amber][id];
  box(boat, ink, 0, 0.3, 0, 1.95, 0.79, 4.6);
  box(boat, tint, 0, 0.62, 0, 2.06, 0.54, 4.64);
  box(boat, white, 0, 0.87, 0, 2.08, 0.15, 4.68);
  box(boat, tint, 0, 0.56, 2.27, 2, 0.71, 1.92, prism);
  box(boat, white, 0, 0.94, 2.27, 2.08, 0.14, 1.98, prism);
  box(boat, white, 0, 1.43, -1.41, 1.72, 1.27, 1.51);
  box(boat, ink, 0, 1.72, -1.41, 1.79, 0.55, 1.58);
  box(boat, aqua, 0, 1.76, -0.604, 1.47, 0.33, 0.06);
  box(boat, ink, 0, 2.15, -1.45, 2.14, 0.19, 1.8);
  box(boat, navigation, 0, 2.26, -1.44, 2.12, 0.06, 1.75);
  box(boat, ink, 0.59, 2.77, -1.64, 0.1, 1.09, 0.1);
  box(boat, ice, 0.59, 3.37, -1.64, 0.15, 0.23, 0.15);
  for (let i = 0; i < 4; i++) {
    const x = i % 2 ? -0.46 : 0.46,
      z = 0.04 + Math.floor(i / 2) * 1.03;
    box(hold, tint, x, 1.35, z, 0.88, 0.77, 0.97);
    box(hold, white, x, 1.35, z, 0.91, 0.8, 0.17);
  }
  for (const d of [-1, 1]) {
    box(boat, navigation, d * 0.86, 1.11, 2.19, 0.21, 0.18, 0.21);
    box(boat, navy, d, 1.16, -0.77, 0.12, 0.64, 2.49);
    for (let i = 0; i < 7; i++) {
      const strip = box(wake, ice, (1.05 + 0.177 * i) * d, 0, -1.2 - i * 0.68, 0.082, 0.052, 0.52);
      strip.rotation.y = -d * 0.23;
    }
  }
  return {
    boat,
    update: (s: TradeCarrierStats, t: number, berth: number) => {
      const a = docks[s.from],
        b = docks[s.to];
      const f = s.active ? s.elapsed / s.duration : 0;
      // Berths and lanes are offset by vessel so orders can share a route.
      boat.position.copy(a).lerp(b, f);
      boat.position.x += (berth - 1) * 3.13;
      boat.position.z += (berth - 1) * 0.12;
      boat.position.y = 0.07 + 0.05 * Math.sin(2 * t + id);
      boat.rotation.set(
        0.024 * Math.cos(t * 3 + id),
        s.active ? Math.atan2(b.x - a.x, b.z - a.z) : 0,
        0.013 * Math.sin(t * 3 + id),
      );
      hold.children.forEach((o, i) => {
        o.visible = i < 2 * s.quantity;
      });
      wake.visible = s.active;
      wake.position.y = 0.12 - boat.position.y;
      wake.scale.z = 1 + 0.085 * Math.sin(7 * t + id);
      return [Math.round(boat.position.x * 100), Math.round(boat.position.z * 100)];
    },
  };
}

function channel(scene: T.Scene) {
  let seed = 303;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 44; i++) {
    const x = (i - 21.5) * 3.8,
      y = 2 + rand() ** 2 * 13,
      z = -66 - rand() * 10;
    box(scene, windows[i % 3], x, y / 2, z, 3.7, y, 4);
    box(scene, navy, x, y + 0.31, z, 3.9, 0.66, 4.23);
    if (y > 7) box(scene, red, x, y + 0.79, z, 0.33, 0.36, 0.33);
  }
  for (let i = 0; i < 49; i++) {
    const angle = i * 0.51,
      width = 7 + rand() * 8,
      h = 3 + rand() * 8;
    box(
      scene,
      ink,
      47 * Math.sin(angle),
      0,
      -27 - 39 * Math.abs(Math.cos(angle)),
      width,
      h,
      width,
      prism,
    );
  }
  // Fairway markers lead to the two berths. A travelling pulse shows priority.
  return [-1, 1].map((d) => {
    const route = d < 0 ? docks.yard : docks.mill;
    const lights: T.Mesh[] = [];
    for (let i = 1; i <= 20; i++) {
      const p = docks.port.clone().lerp(route, i / 21);
      const lamp = box(
        scene,
        d < 0 ? amber : aqua,
        p.x + 0.08 * d,
        0.088,
        p.z,
        0.21,
        0.12,
        0.42,
        bulb,
      );
      lamp.rotation.y = d * 0.56;
      lights.push(lamp);
    }
    return (active: boolean, t: number) =>
      lights.forEach((l, i) => {
        const f = active ? 1 + 1.46 * Math.pow(0.5 + 0.5 * Math.cos(i * 0.57 - t * 6), 4) : 0.63;
        l.scale.set(0.23 * f, 0.11 * f, 0.41 * f);
      });
  });
}

type Log = { mode: number; markets: boolean; won: number; last: string };
type Goal = {
  shift: number;
  left: number;
  yard: number;
  mill: number;
  needY: number;
  needM: number;
};

export function archipelago(
  game: Game,
  level: Level,
  scene: T.Scene,
  camera: T.PerspectiveCamera,
  pilot: GameModel,
) {
  const clock = { value: 0 },
    sky = harborSky(scene, clock);
  const fog = new T.FogExp2(0x463466, 0.012);
  scene.fog = fog;
  const sun = new T.DirectionalLight(0xffe3cc, 2.9);
  sun.position.set(-5, 8, 4);
  const spot = new T.SpotLight(0xffca77, 940, 21, 0.32, 0.55, 2);
  scene.add(sun, new T.HemisphereLight(0xbac9ff, 0xcd95db, 1.75), spot, spot.target);
  const lanes = channel(scene);
  const docksView = [
    island(scene, 0, -29, 0),
    island(scene, -18.5, 0.6, -1),
    island(scene, 18.5, 0.6, 1),
  ];
  const fleet = [0, 1, 2].map((i) => tug(scene, i));
  const captain = level.own(pilot);
  captain.scene.position.set(-0.29, 2.32, -1.25);
  captain.scene.scale.setScalar(0.86);
  fleet[0].boat.add(captain.scene);
  const action = level.own(
    captain.animator({ idle: 'Idle', signal: { clip: 'Strike', once: true, speed: 1.25 } }),
  );
  // The old water pass has one baked northbound wake. Use vessel-local
  // geometry instead so each foam trail follows its own ship heading.
  const offshore = new T.Group();
  offshore.position.set(500, 0, 500);
  const pass = level.own(new HarborPass(scene, clock, offshore));
  game.postProcess = pass;
  const hud = level.own(new HarbourBoard(pass.overlayRoot));
  return {
    signal() {
      action.trigger('signal');
    },
    draw(s: TradeStats, log: Log, goal: Goal, saved: number) {
      const t = (clock.value = s.tick / 60),
        [port, yard, mill] = s.sites;
      // Keep the western berths for westbound ships, including on return.
      const side = (q: TradeCarrierStats) => docks[q.from].x + docks[q.to].x;
      const order = s.carriers.slice().sort((a, b) => side(a) - side(b) || a.id - b.id);
      const positions = s.carriers.map((ship, i) => fleet[i].update(ship, t, order.indexOf(ship)));
      for (const [i, p] of s.sites.entries()) docksView[i](p.stock, s.priority === p.id, t);
      lanes[0](s.priority === 'yard', t);
      lanes[1](s.priority === 'mill', t);
      const p = fleet[0].boat.position;
      spot.position.set(p.x + 3, 7, p.z + 1);
      spot.target.position.set(p.x, 1.5, p.z);
      if (log.mode === 1) {
        camera.position.set(p.x - 3, 4.62, p.z + 8.5);
        camera.lookAt(p.x, 1.8, p.z - 0.43);
      } else if (log.mode === 2) {
        camera.position.set(0, 49, -5);
        camera.lookAt(0, 0, -13);
      } else {
        camera.position.set(0, 11.23, 33);
        camera.lookAt(0, 7.61, -9);
      }
      sky.position.copy(camera.position);
      const next = s.priority === 'yard' ? 'A' : s.priority === 'mill' ? 'D' : 'AUTO';
      const trip = s.carriers.filter((q) => q.quantity).length;
      const status = s.blocked
        ? 'TIDE ' + Math.ceil(s.remaining / 60) + 'S'
        : trip
          ? trip + ' LOADED'
          : 'RETURNING';
      const quote = (i: typeof port) => i.decision.toUpperCase() + ' ' + i.price + ' CR';
      let hint = 'A YARD   D MILL   SPACE AUTO   N TRADE   F SHIP   M MAP   P SAVE   R RESET';
      if (log.markets)
        hint =
          'NPC   /  KAI ' +
          quote(port) +
          '   /   MIRA ' +
          quote(yard) +
          '   /   SOL ' +
          quote(mill) +
          '   N BACK';
      else if (log.last && (goal.left === 0 || goal.left > 300))
        hint =
          'CONTRACT ' + log.last + '   /   ' + log.won + ' WON    A YARD   D MILL   SPACE AUTO';
      else if (saved && s.tick - saved < 34)
        hint = 'SAVED   /   ' + saved + '     ' + hint.slice(0, 57);
      hud.paint(
        [
          'NIGHTPORT / ' + goal.shift,
          status + '   NEXT ' + next,
          s.credits + ' CR   /   ' + s.delivered + ' TRADED',
          'DELIVER   /   ' + Math.ceil(goal.left / 60) + 'S',
          'A YARD ' + goal.yard + '/' + goal.needY + '  IN ' + yard.incoming,
          'D MILL ' + goal.mill + '/' + goal.needM + '  IN ' + mill.incoming,
        ],
        hint,
        s.blocked,
      );
      return { positions, clip: captain.current };
    },
  };
}
