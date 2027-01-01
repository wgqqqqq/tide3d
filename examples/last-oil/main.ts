import * as T from '@tide3d/three';
import { Game, GamePanel, levels, ui } from '@tide3d/engine';
import { traveller } from '../beacon-isles/art';
import { harbor, van } from '../lantern-harbor/harbor';
import { footpath, promenade, walkerFlow } from '../lantern-harbor/promenade';
import { shipment, streets, traffic, trucks } from '../lantern-harbor/streets';

import { market, workers, district } from './district';
import { bankBuildings } from './buildings';
import { bind, bakeColors } from './render';

const camera = new T.PerspectiveCamera(45, 1.6, 0.1, 240);
const game = new Game({
  scene: new T.Scene(),
  camera,
  systems: [levels, ui],
  saveKey: 'last-oil.v2',
  keys: {
    KeyA: 'left',
    KeyD: 'right',
    KeyF: 'strike',
    KeyE: 'ignite',
    Space: 'bridge',
    KeyX: 'north',
    KeyV: 'track',
    KeyK: 'save',
    KeyR: 'restart',
    KeyY: 'retry',
  },
});
const { input } = game;
const deadline = 180 * 60;
const attacks = [-8, 0, 8, 0, -8, 0, 8, 0, -8, 0, 8];

game.levels.add('watch', (level) => {
  const roads = level.own(streets()),
    path = level.own(footpath()),
    aisles = level.own(market());
  const {
    state: s,
    systems: { cars, cargo, people, porters },
  } = level.world('shift', {
    version: 2,
    state: {
      x: -800,
      closed: false,
      blocked: false,
      tracking: false,
      hp: 3,
      repel: 0,
      strike: 0,
      ignited: 0,
    },
    systems: {
      porters: (saved) => workers(aisles, saved),
      cars: (saved) => traffic(roads, saved, 0.23),
      people: (saved) => walkerFlow(path, saved),
      cargo: (saved) => shipment(roads, saved),
    },
    validate({ state, systems }) {
      const tick = systems.cars.stats.tick;
      systems.cargo.assertAt(tick);
      const arrival = systems.cargo.arrival('oil');
      return (
        systems.people.stats.tick === tick &&
        systems.porters.stats.tick === tick &&
        tick <= deadline &&
        [state.closed, state.blocked, state.tracking].every((v) => typeof v === 'boolean') &&
        [state.x, state.hp, state.repel, state.strike, state.ignited].every(Number.isSafeInteger) &&
        Math.abs(state.x) <= 1050 &&
        state.hp >= 0 &&
        state.hp <= 3 &&
        state.strike >= 0 &&
        state.strike <= tick &&
        state.repel >= 0 &&
        state.repel <= Math.min(attacks.length, Math.floor(tick / 900) + 1) &&
        (!state.ignited ||
          (arrival !== undefined && state.ignited >= arrival && state.ignited <= tick))
      );
    },
  });
  const focus = () => (s.tracking ? cars.get(trucks[0])!.x : s.x / 100);
  const initial = focus();
  people.observe({ minX: initial - 14, maxX: initial + 14, minZ: 1, maxZ: 3 });
  const banks = bankBuildings(level),
    view = harbor(level, roads, true, bakeColors, banks.replacedCells),
    depots = district(level, porters, bind),
    crowd = promenade(level, people);
  const hero = traveller();
  const fleet = [0xee5c34, 0x13bca5, 0xffb01f].map((c, i) => level.register(trucks[i], van(c)));
  const beacon = new T.Mesh(
    level.own(new T.ConeGeometry(0.22, 0.43, 5)),
    level.own(new T.MeshBasicMaterial({ color: 0xffed81 })),
  );
  beacon.rotation.x = Math.PI;
  const core = new T.Mesh(
    level.own(new T.OctahedronGeometry(0.52)),
    level.own(new T.MeshStandardMaterial({ color: 0xd3193b, emissive: 0x85001e })),
  );
  const pulse = new T.Mesh(
    level.own(new T.TorusGeometry(0.7, 0.054, 5, 28)),
    level.own(new T.MeshBasicMaterial({ color: 0x92ffef })),
  );
  pulse.rotation.x = Math.PI / 2;
  level.add(...fleet, beacon, core, pulse, level.register('keeper', hero.node));
  const info = new GamePanel(274, 51),
    keys = new GamePanel(534, 21);
  level.mount(info, { anchor: 'top-left', width: 274 / 640, margin: 0.035 });
  level.mount(keys, { anchor: 'bottom', width: 534 / 640, margin: 0.034 });
  const ink = 0x1a1e34,
    gold = 0xffc460,
    white = 0xfff5dc;
  keys
    .rect(0, 0, 534, 21, ink)
    .text(
      'A D MOVE   F HIT   E LIGHT   SPACE BRIDGE   X NORTH   V TRUCK   K SAVE   R RESET',
      12,
      7,
      { scale: 1, color: white },
    );
  let label = '',
    savedAt = -600;
  const result = () =>
    !s.hp ? 'lost' : cars.stats.tick < deadline ? 'guard' : s.ignited ? 'lit' : 'dark';
  // One raid every 15 s. A successful strike repels it before it reaches the deck.
  function danger(tick: number) {
    const index = Math.floor(tick / 900);
    if (index >= attacks.length || s.repel === index + 1) return;
    return attacks[index];
  }
  function syncFleet() {
    for (const a of cars.agents) {
      const truck = fleet[trucks.indexOf(a.key!)];
      truck.visible = view.resident(view.grid.cellAt(a));
      truck.position.set(a.x, 0, a.z);
      truck.rotation.y = a.yaw;
    }
    beacon.visible = fleet[0].visible;
    beacon.position.copy(fleet[0].position);
    beacon.position.y = 1.8 + 0.11 * Math.sin(cars.stats.tick / 12);
  }
  function present() {
    const tick = cars.stats.tick,
      x = s.x / 100,
      center = focus(),
      target = danger(tick);
    // Async publication may finish after this tick, including on cold start.
    // Refresh poses without advancing the clock. Teardown cancels the callback.
    if (view.grid.update([center, 0]) && 'settled' in view.grid)
      void level.whenReady(view.grid.settled(), syncFleet);
    banks.update(center);
    camera.position.set(center, 6.3, 15.6);
    camera.lookAt(center - Math.max(0, center - 3) * 0.6, 2.14, -0.1);
    hero.node.position.set(x, 0, 4.72);
    syncFleet();
    const lit = !!s.ignited && s.hp > 0;
    view.animate(tick / 60, s.closed, lit, s.blocked);
    core.visible = target !== undefined && result() === 'guard';
    if (core.visible) {
      core.position.set(target!, 1.1 + (899 - (tick % 900)) / 270, 4.65);
      core.rotation.y = tick / 12;
    }
    pulse.visible = s.strike > 0 && tick - s.strike < 24;
    pulse.position.set(x, 0.8, 4.72);
    if (pulse.visible) pulse.scale.setScalar(0.5 + (tick - s.strike) / 12);
    const time = Math.ceil((deadline - tick) / 60);
    const objective = lit ? 'HOLD LIGHT' : cargo.stock('east') ? 'LIGHT EAST' : 'GUARD OIL';
    const next =
      result() !== 'guard' ? (result() === 'lit' ? 'HARBOR SAFE' : 'LIGHT LOST') : objective;
    const raid =
      target === undefined
        ? 'CLEAR'
        : (tick % 900 >= 540 ? 'HIT ' : 'GO ') +
          (target === 0 ? 'MID' : target < 0 ? 'WEST' : 'EAST') +
          ' ' +
          Math.ceil((900 - (tick % 900)) / 60);
    const route = (s.closed ? 'MAIN X' : 'MAIN O') + '  ' + (s.blocked ? 'NORTH X' : 'NORTH O');
    const msg =
      (tick - savedAt < 120 ? 'SAVED' : raid) + '   ' + route + (s.tracking ? '   CAM' : '');
    const title = time + 'S  HP' + s.hp + '  ' + next;
    if (label === title + msg) return;
    label = title + msg;
    info.clear().rect(0, 0, 274, 51, ink).rect(0, 0, 4, 51, gold);
    info.text(title, 12, 8, { color: white, scale: 2 });
    info.text(msg, 12, 33, { color: gold, scale: 1 });
  }
  level.inspect('watch', () => ({
    ...s,
    tick: cars.stats.tick,
    result: result(),
    arrival: cargo.arrival('oil') ?? null,
    stock: cargo.stock('east'),
    carrier: cars.get(trucks[0]),
    stranded: cars.stats.stranded,
    violations: cars.stats.violations,
    rerouted: cars.stats.rerouted,
    cruising: people.cruising,
    carrierVisible: fleet[0].visible,
    market: depots.inspect(),
    stream: view.inspect(),
    assets: banks.inspect(),
  }));
  level.onTick(() => {
    if (input.pressed('restart')) {
      game.restart(null);
      game.levels.go('watch');
      return;
    }
    if (input.pressed('retry')) banks.retryFailed();
    if (result() === 'guard') {
      if (input.pressed('bridge')) s.closed = !s.closed;
      if (input.pressed('north')) s.blocked = !s.blocked;
      if (input.pressed('track')) s.tracking = !s.tracking;
      const dx = input.axis()[0];
      s.x = T.MathUtils.clamp(s.x + Math.round(dx * 5), -1050, 1050);
      const { tick } = cars.step(s.blocked ? (s.closed ? [1, 4] : 4) : s.closed ? 1 : -1);
      depots.step(focus());
      crowd.step(focus(), 14, false);
      cargo.observe(tick, 'oil', trucks[0], cars.get(trucks[0])!);
      const x = danger(tick);
      if (input.pressed('strike') && tick - s.strike >= 24) {
        s.strike = tick;
        if (x !== undefined && tick % 900 >= 540 && Math.abs(x * 100 - s.x) <= 140)
          s.repel = Math.floor(tick / 900) + 1;
      }
      if (tick % 900 === 899 && danger(tick) !== undefined) s.hp--;
      if (input.pressed('ignite') && s.x >= 720 && !s.ignited && cargo.stock('east'))
        s.ignited = tick;
    }
    if (input.pressed('save')) {
      game.save();
      savedAt = cars.stats.tick;
    }
    present();
  });
  present();
});
game.load();
game.levels.go('watch');
game.start();
