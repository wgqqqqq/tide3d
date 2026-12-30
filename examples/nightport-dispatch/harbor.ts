import * as T from '@tide3d/three';
import { streamCells, type Game, type Level, type GameModel } from '@tide3d/engine';
import type { LogisticsStats } from '@tide3d/engine/kits';
import { HarbourBoard } from '../nightport/board';
import { amber, aqua, box, harbor, ink, ochre, quay, white, red } from '../nightport/port';
import { HarborPass, harborSky } from '../nightport/tide';
import { storm } from '../nightport/storm';

type Log = {
  away: boolean;
  map: boolean;
  crew: boolean;
  lights: boolean;
  previous: string;
  shift: number;
  won: number;
  last: string;
};
type Goal = { hulls: number; cells: number; targets: number[]; left: number };
const side = (id?: string | null) => (id === 'mill' ? 1 : id === 'yard' ? -1 : 0);
const label = (id?: string | null) => (id === 'mill' ? 'D' : id === 'yard' ? 'A' : 'AUTO');

// Physical A / D signs are visible above the two factories even from the bridge.
function factory(root: T.Group, d: number) {
  const sign = new T.Group();
  sign.position.set(d * 7.35, 5.66, -7.35);
  sign.scale.y = 0.74;
  sign.rotation.y = -d * 0.51;
  root.add(sign);
  box(sign, ink, 0, 0, 0, 2.48, 2.62, 0.38);
  const m = d === 1 ? aqua : amber;
  for (const y of [-1.23, 1.23]) box(sign, m, 0, y, 0.19, 2.37, 0.07, 0.07);
  const glyph = d === 1 ? ['110', '101', '101', '101', '110'] : ['010', '101', '111', '101', '101'];
  glyph.forEach((row, j) =>
    Array.from(row, (cell, i) => {
      if (cell === '1') box(sign, m, (i - 1) * 0.44, 0.8 - j * 0.4, 0.26, 0.42, 0.38, 0.12);
    }),
  );
  const bins = new T.Group();
  root.add(bins);
  for (let i = 0; i < 6; i++) {
    const x = d * 6.86,
      y = 1.26 + Math.floor(i / 3) * 0.58,
      z = -9.45 + (i % 3) * 0.77;
    box(bins, white, x, y, z, 0.72, 0.55, 0.73);
    box(bins, m, x, y, z, 0.74, 0.56, 0.13);
  }
  const lamp = box(sign, m, 0, -1.44, 0, 2.86, 0.18, 0.42);
  return (amount: number, priority: boolean) => {
    bins.children.forEach((n, i) => {
      n.visible = i < amount * 2;
    });
    lamp.visible = priority;
  };
}

function freighter(scene: T.Scene) {
  const boat = new T.Group(),
    stack = new T.Group();
  scene.add(boat);
  boat.add(stack);
  box(boat, ink, 0, 0.34, 0, 2.14, 0.87, 5.3);
  box(boat, ochre, 0, 0.72, 0, 2.18, 0.22, 5.35);
  box(boat, white, 0, 1.48, -1.7, 1.84, 1.4, 1.47);
  box(boat, ink, 0, 1.73, -1.7, 1.93, 0.56, 1.51);
  box(boat, aqua, 0, 1.73, -0.93, 1.53, 0.35, 0.08);
  box(boat, ink, 0, 2.24, -1.7, 2.18, 0.18, 1.7);
  box(boat, white, 0.39, 2.74, -1.5, 0.06, 1, 0.06);
  box(boat, amber, 0.39, 3.2, -1.5, 0.14, 0.17, 0.14);
  for (const d of [-1, 1]) {
    box(boat, d === 1 ? aqua : red, 0.98 * d, 0.97, 2.45, 0.12, 0.21, 0.14);
    for (let i = 0; i < 3; i++) {
      const x = d * 0.49,
        z = -0.3 + i * 1.11;
      box(stack, ochre, x, 1.28, z, 0.93, 0.92, 1.07);
      box(stack, white, x, 1.28, z, 0.25, 0.95, 1.08);
    }
  }
  return { boat, stack };
}

// The captain and controls stay on a launch when the camera visits the source.
function bridge(scene: T.Scene) {
  const deck = new T.Group();
  scene.add(deck);
  box(deck, ink, 0, 0.26, 1.3, 5.82, 0.89, 3.62);
  for (let i = 0; i < 10; i++) box(deck, white, 0, 0.73, -0.36 + i * 0.36, 5.8, 0.04, 0.34);
  for (const d of [-1, 1]) {
    box(deck, ochre, 2.77 * d, 0.94, 1.32, 0.3, 0.42, 3.61);
    box(deck, ink, 2.75 * d, 1.22, 1.32, 0.24, 0.18, 3.6);
    box(deck, d > 0 ? aqua : amber, d * 2.61, 1.23, 1.32, 0.05, 0.05, 3.52);
    box(deck, ink, d * 1.88, 1.15, -0.28, 1.66, 0.92, 0.63);
    box(deck, d > 0 ? aqua : amber, 1.88 * d, 1.65, -0.28, 1.4, 0.08, 0.4);
    for (let j = -1; j <= 1; j++)
      box(deck, white, d * 1.88 + 0.38 * j, 1.09, 0.04, 0.21, 0.26, 0.08);
  }
  box(deck, ink, 0, 1.1, -0.49, 2.3, 0.72, 0.21);
  return deck;
}

export function harborView(
  game: Game,
  level: Level,
  scene: T.Scene,
  camera: T.PerspectiveCamera,
  pilot: GameModel,
) {
  const clock = { value: 0 },
    sky = harborSky(scene, clock);
  sky.name = 'harbor-sky';
  const fog = new T.FogExp2(0x40305e, 0.012);
  scene.fog = fog;
  const lamp = harbor(scene);
  const weather = level.own(storm(scene));
  const { boat, stack } = freighter(scene),
    deck = bridge(scene);
  const pass = level.own(new HarborPass(scene, clock, boat));
  game.postProcess = pass;
  const board = level.own(new HarbourBoard(pass.overlayRoot));
  const actor = level.own(pilot);
  actor.scene.scale.setScalar(1.24);
  actor.scene.position.set(-1.02, 0.76, 0.51);
  deck.add(actor.scene);
  const animator = level.own(
    actor.animator({ idle: 'Idle', signal: { clip: 'Strike', once: true, speed: 1.4 } }),
  );
  const warehouse = new T.Group();
  const updateBins = [factory(warehouse, -1), factory(warehouse, 1)];
  const cells = level.own(
    streamCells(
      16,
      1,
      (i, j) => {
        const group = quay(i, j);
        if (!i && !j) group.add(warehouse);
        scene.add(group);
        return group;
      },
      (g) => g.removeFromParent(),
    ),
  );
  lamp.angle = 0.27;
  lamp.penumbra = 0.52;
  lamp.distance = 28;
  const target = lamp.target.position;
  return {
    signal() {
      animator.trigger('signal');
    },
    draw(s: LogisticsStats, log: Log, goal: Goal, checkpoint: number) {
      const t = (clock.value = s.tick / 60),
        ship = s.shipment,
        focus = side(ship?.id ?? s.priority);
      const progress = ship ? ship.elapsed / ship.duration : 0;
      const origin = side(log.previous);
      // A trip includes the empty return to the warehouse for all but the first load.
      const u = origin ? (progress - 0.4) / 0.6 : progress;
      const lane = u < 0 ? origin : focus;
      const distance = u < 0 ? -1.5 * u : u;
      stack.visible = !!ship && u >= 0;
      boat.position.set(
        lane * 4.14 * distance,
        0.08 + 0.06 * Math.sin(t * 2.1),
        -43 + 36 * distance,
      );
      boat.rotation.set(
        0.02 * Math.cos(t * 2.8),
        u < 0 ? Math.PI + origin * 0.116 : focus * 0.116,
        0.019 * Math.sin(t * 2.7),
      );
      const z = log.away ? -48 : 0;
      deck.position.z = z;
      actor.scene.rotation.y = Math.PI + side(s.priority) * 0.71;
      cells.update(8, z + 8);
      const [yard, mill] = s.sites;
      updateBins[0](yard.stock, s.priority === 'yard');
      updateBins[1](mill.stock, s.priority === 'mill');
      const aim = focus || 1;
      lamp.position.set(-aim * 6.2, 7.6, ship ? boat.position.z + 3 : -4);
      if (ship) target.copy(boat.position).y += 1.3;
      else target.set(aim * 7.2, 2.54, -7.15 + Math.sin(t * 2) * 1.6);
      lamp.color.setHex(aim === 1 ? 0x64eeff : 0xffb65b);
      lamp.intensity = log.lights ? 1300 : 0;
      if (log.map) {
        camera.position.set(1, 35, 6);
        camera.lookAt(0, 0, -24);
      } else if (log.away) {
        camera.position.set(-0.5, 4.7, z - 7);
        camera.lookAt(-1, 1, z + 11);
      } else {
        camera.position.set(0.65, 3.14, 5.42);
        camera.lookAt(0.16, 2.61, -7);
      }
      sky.position.copy(camera.position);
      fog.density = log.map ? 0.007 : s.blocked ? 0.016 : 0.011;
      weather.update(s.tick, s.blocked, false, yard.stalled && mill.stalled);
      const head = log.away
        ? 'SOURCE / ' + s.reserve
        : 'NIGHTPORT / ' + (goal.left === 0 ? log.shift - 1 : log.shift);
      const status = s.blocked
        ? 'STORM ' + Math.ceil(s.remaining / 60) + 'S'
        : ship
          ? 'TO ' + label(ship.id) + ' / ' + Math.ceil((ship.duration - ship.elapsed) / 60) + 'S'
          : 'WAITING';
      const hints = 'A YARD  D MILL  SPACE AUTO  F VISIT  M MAP  L LIGHT  N CREW  P SAVE  R RESET';
      let message = hints;
      if (log.crew)
        message =
          'GATHER ' +
          s.gatherers +
          '   SHIP ' +
          s.carriers +
          '   A ' +
          yard.makers +
          '   D ' +
          mill.makers +
          '   REST ' +
          s.idle +
          '   N BACK';
      else if (checkpoint > 0 && s.tick - checkpoint < 42)
        message = 'SHIFT SAVED / ' + checkpoint + '   -   ' + hints.slice(0, 49);
      if (log.last && (goal.left <= 0 || goal.left > 710))
        message =
          'CONTRACT ' + log.last + '   /   ' + log.won + ' WON   /   A YARD   D MILL   SPACE AUTO';
      board.paint(
        [
          head,
          status + '  NEXT ' + label(s.priority),
          s.credits + ' CR  /  ' + s.population + ' CREW',
          'ORDER  /  ' + Math.ceil(goal.left / 60) + 'S',
          'A HULLS ' + goal.hulls + '/' + goal.targets[0] + '   ORE ' + yard.stock,
          'D CELLS ' + goal.cells + '/' + goal.targets[1] + '   ORE ' + mill.stock,
        ],
        message,
        s.blocked,
      );
      return {
        ...cells.stats,
        lit: lamp.intensity,
        aim: target.toArray().map((x) => Math.round(x * 1000)),
        clip: pilot.current,
        inPort: !log.away,
      };
    },
  };
}
