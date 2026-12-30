// Exercise the public Game API with the Rust/Wasm simulation and no GPU.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { Group, Scene, PerspectiveCamera } from '../../target/tide3d-three/index.js';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
const hook = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return {
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
      shortCircuit: true,
    };
  },
});
const { Game, levels: levelsSystem, NavGrid } = await import('./index.js');
const { addClock, addEscort, WorldClock } = await import('./kits.js');
hook.deregister();
globalThis.__tideAgent = true;
globalThis.__tideHost = { createSimulation: () => new Simulation() };

const createGame = () => new Game({ systems: [levelsSystem], scene: new Scene(), camera: new PerspectiveCamera() }).start();

// One hour per tick lets this fixture cross midnight and wait out a storm in
// the same handful of ticks as an escort crossing a six-cell island bridge.
function port(data, speed = 120) {
  const game = createGame();
  if (data) game.load(data);
  const s = {
    game,
    playing: true,
    arrivals: 0,
    tick(n = 1) {
      for (let i = 0; i < n; i++) game.step();
    },
  };
  const enabled = () => s.playing;
  game.levels.add('port', (level) => {
    s.grid = level.own(new NavGrid(7, 1));
    s.clock = addClock(level, 'sun', { hour: 22, daySeconds: 0.4, enabled });
    const leader = new Group(),
      courier = new Group();
    courier.position.set(-6, 0, 2);
    leader.position.copy(courier.position);
    level.add(leader);
    s.leader = leader;
    s.courier = courier;
    s.escort = addEscort(level, 'courier', courier, {
      grid: s.grid,
      leader,
      enabled,
      origin: [-6, 2],
      cellSize: 2,
      speed,
      radius: 2,
      destination: [6, 2],
      onArrive: () => {
        s.arrivals++;
      },
    });
  });
  game.levels.add('sea', () => {});
  game.levels.go('port');
  return s;
}

test('world time rolls past midnight and fast-forward consumes only elapsed weather ticks', () => {
  const clock = new WorldClock({ hour: 23, daySeconds: 24, weather: 'fog' });
  clock.setWeather('storm', 3);
  clock.advanceTo(0);
  assert.equal(clock.day, 2);
  assert.equal(clock.hour, 0);
  assert.equal(clock.snapshot().remaining, 120);
  const midnight = clock.snapshot();
  clock.advanceTo(0);
  assert.deepEqual(clock.snapshot(), midnight);
  clock.advanceTo(2);
  assert.equal(clock.weather, 'fog');
  assert.equal(clock.snapshot().remaining, 0);
  clock.setWeather('rain');
  clock.advanceTo(1);
  assert.equal(clock.day, 3);
  assert.equal(clock.weather, 'rain');
  clock.restore(midnight);
  clock.step();
  assert.equal(clock.weather, 'storm');
  assert.equal(clock.snapshot().remaining, 119);
  const before = clock.snapshot();
  assert.throws(() => clock.advanceTo(24));
  assert.throws(() => clock.setWeather(' ', 1));
  assert.throws(() => clock.setWeather('storm', -1));
  assert.throws(() => clock.restore({ ...before, period: 1 }));
  assert.deepEqual(clock.snapshot(), before);
  assert.throws(() => new WorldClock({ daySeconds: 0 }));
  assert.throws(() => new WorldClock({ hour: NaN }));
});

test('escort needs a nearby leader, waits and replans on gate changes', () => {
  const { game, leader, courier, escort, grid, clock, tick } = port();
  assert.equal(game.find('courier'), courier);
  assert.deepEqual(game.query('escort'), [courier]);
  leader.position.x = 0;
  assert.equal(escort.start(), false);
  assert.equal(escort.status, 'idle');
  leader.position.x = -6;
  grid.setBlocked(3, 0);
  assert.equal(escort.start(), true);
  assert.equal(escort.start(), false);
  tick();
  assert.equal(escort.status, 'blocked');
  assert.equal(courier.position.x, -6);
  grid.setBlocked(3, 0, false);
  tick(2);
  assert.equal(escort.status, 'moving');
  assert.equal(courier.position.x, -2);
  tick();
  assert.equal(escort.status, 'waiting');
  assert.equal(courier.position.x, -2);
  leader.position.x = 0;
  grid.setBlocked(4, 0);
  tick();
  assert.equal(escort.status, 'blocked');
  grid.setBlocked(4, 0, false);
  tick();
  assert.equal(courier.position.x, 0);
  assert.equal(clock.hour, 4);
  game.levels.clear();
});

test('pause and save restore travel and storm duration, including a single arrival callback', () => {
  const a = port();
  a.clock.setWeather('storm', 5 / 60);
  a.escort.start();
  a.tick(2);
  assert.equal(a.clock.hour, 0);
  assert.equal(a.clock.day, 2);
  a.playing = false;
  const saved = a.game.save();
  a.tick(10);
  const frozen = a.game.snapshot();
  assert.equal(frozen.clocks.sun.remaining, 3);
  assert.deepEqual(frozen.escorts.courier.position, [-2, 2]);
  assert.deepEqual(frozen.clocks.sun, saved.levels.port['clock:sun']);
  assert.deepEqual(frozen.escorts.courier, saved.levels.port['escort:courier']);
  const b = port(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(a.escort.snapshot(), b.escort.snapshot());
  for (const s of [a, b]) {
    s.playing = true;
    s.tick();
    assert.equal(s.escort.status, 'waiting');
    s.leader.position.x = 0;
    s.tick();
    assert.equal(s.clock.weather, 'storm');
    s.tick();
    assert.equal(s.clock.weather, 'clear');
    s.leader.position.x = 4;
    s.tick(8);
    assert.equal(s.escort.status, 'arrived');
    assert.equal(s.courier.position.x, 6);
    assert.equal(s.arrivals, 1);
    assert.equal(s.escort.start(), false);
  }
  assert.deepEqual(a.clock.snapshot(), b.clock.snapshot());
  assert.deepEqual(a.escort.snapshot(), b.escort.snapshot());
  const c = port(b.game.save());
  c.tick(3);
  assert.equal(c.escort.status, 'arrived');
  assert.equal(c.arrivals, 0);
  for (const s of [a, b, c]) s.game.levels.clear();
});

test('leaving detaches actors, freezes the old clock, and restores waiting on re-entry', () => {
  const s = port();
  const { game, clock, escort, courier, grid } = s;
  game.levels.go('sea');
  assert.equal(escort.start(), false);
  assert.equal(courier.parent, null);
  assert.equal(game.snapshot().escorts, undefined);
  assert.equal(game.snapshot().clocks, undefined);
  assert.throws(() => grid.isBlocked(0, 0), /disposed/);
  s.tick(12);
  assert.equal(clock.hour, 22);
  game.levels.go('port');
  assert.notEqual(s.escort, escort);
  assert.ok(s.escort.start());
  s.tick(4);
  const waiting = s.escort.snapshot();
  assert.equal(waiting.status, 'waiting');
  const time = s.clock.snapshot();
  game.levels.go('sea');
  s.tick(10);
  game.levels.go('port');
  assert.deepEqual(s.escort.snapshot(), waiting);
  assert.deepEqual(s.clock.snapshot(), time);
  s.leader.position.x = 0;
  s.tick();
  assert.equal(s.escort.status, 'moving');
  assert.equal(s.courier.position.x, 0);
  game.levels.clear();
});

test('invalid world checkpoints reject rebuilding without replacing the active level', () => {
  const s = port();
  const active = s.game.find('courier');
  const valid = s.game.save();
  for (const corrupt of [
    (row) => {
      row['clock:sun'].ticks = -1;
    },
    (row) => {
      row['clock:sun'].remaining = -2;
    },
    (row) => {
      row['escort:courier'].status = 'leaving';
    },
    (row) => {
      row['escort:courier'].position = [120, 2];
    },
  ]) {
    const saved = structuredClone(valid);
    corrupt(saved.levels.port);
    s.game.load(saved);
    assert.throws(() => s.game.levels.go('port'), { code: 'TIDE_WORLD_SAVE' });
    assert.equal(s.game.levels.current, 'port');
    assert.equal(s.game.find('courier'), active);
  }
  s.game.levels.clear();
});

test('checkpoint in the first half of an edge continues without retracing it', () => {
  const a = port(undefined, 6);
  a.escort.start();
  a.tick(3);
  const b = port(JSON.parse(JSON.stringify(a.game.save())), 6);
  for (let i = 0; i < 14; i++) {
    a.tick();
    b.tick();
    assert.deepEqual(a.escort.snapshot(), b.escort.snapshot());
  }
  a.game.levels.clear();
  b.game.levels.clear();
});
