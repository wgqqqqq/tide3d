// node --experimental-strip-types --test examples/tide-city/drive.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { Drive, closure, rail, coupeBounds, finish, gates, trafficX } from './drive.ts';

test('all lanes avoid the work zone and return to their lane after the bridge', () => {
  for (const lane of [-6.45, -2.15, 2.15, 6.45]) {
    assert.equal(trafficX(lane, 70), lane);
    for (let d = closure.from - 3; d <= closure.to + 3; d++) assert.ok(trafficX(lane, d) < -1.2);
    assert.equal(trafficX(lane, 385), lane);
  }
});
test('demo completes all gates under the same collision rules', () => {
  const s = new Drive();
  s.start(true);
  for (let i = 0; i < 60 * 45 && s.mode === 'run'; i++) s.step(false, false, 0);
  assert.equal(s.mode, 'win');
  assert.equal(s.d, finish);
  assert.equal(s.damage, 0);
  assert.equal(s.passes, gates.length);
  assert.ok(Math.abs(s.clock + s.t - 51) < 0.001);
});
test('a player can complete the drive with digital inputs', () => {
  const s = new Drive();
  s.start();
  for (let i = 0; i < 60 * 45 && s.mode === 'run'; i++) {
    const turn = i >= 301 && i < 331 ? -1 : i >= 703 && i < 734 ? 1 : 0;
    s.step(true, false, turn);
  }
  assert.equal(s.mode, 'win');
  assert.equal(s.passes, 3);
  assert.equal(s.damage, 0);
});
test('barricade stops the player, steering left frees the car', () => {
  const s = new Drive();
  s.start();
  s.traffic = [];
  for (let i = 0; i < 60 * 11; i++) s.step(true, false, 0);
  assert.ok(s.d < closure.from);
  assert.equal(s.speed, 0);
  for (let i = 0; i < 60 * 9; i++) s.step(true, false, s.x > -4 ? -1 : 0);
  assert.ok(s.d > closure.to);
});
test('pause freezes all motion and the clock, timeout and restart clear the round', () => {
  const s = new Drive();
  s.start();
  s.pause();
  const initial = JSON.stringify(s);
  for (let i = 0; i < 120; i++) s.step(true, false, -1);
  assert.equal(JSON.stringify(s), initial);
  s.pause();
  for (let i = 0; i < 60 * 43; i++) s.step(false, true, 0);
  assert.equal(s.mode, 'lost');
  s.start();
  assert.equal(s.clock, 42);
  assert.equal(s.d, 0);
  assert.equal(s.t, 0);
});

function clear(s) {
  const { halfWidth: w, halfLength: l } = coupeBounds;
  assert.ok(Math.abs(s.x) + w < rail);
  assert.ok(
    s.d + l < closure.from - closure.face ||
      s.d - l > closure.to + closure.face ||
      s.x + w < -closure.divider,
  );
  for (let i = 0; i < s.traffic.length; i++) {
    const c = s.traffic[i];
    assert.ok(Math.abs(c.x - s.x) >= w + c.halfWidth || Math.abs(c.d - s.d) >= l + c.halfLength);
    for (let j = 0; j < i; j++) {
      const b = s.traffic[j];
      assert.ok(
        Math.abs(c.x - b.x) >= b.halfWidth + c.halfWidth ||
          Math.abs(c.d - b.d) >= b.halfLength + c.halfLength,
      );
    }
  }
}
test('one continuous barrier contact is one impact, even under throttle', () => {
  const s = new Drive();
  s.start();
  s.traffic = [];
  for (let i = 0; i < 1000; i++) {
    s.step(true, false, 0);
    clear(s);
  }
  assert.equal(s.damage, 1);
  assert.equal(s.speed, 0);
});
test('braking in front of a following truck and restarting leaves a safe gap', () => {
  const s = new Drive();
  s.start();
  const truck = s.traffic[0];
  s.traffic = [truck];
  s.d = 54;
  s.x = truck.x;
  for (let i = 0; i < 400; i++) {
    s.step(false, true, 0);
    clear(s);
  }
  assert.equal(truck.v, 0);
  assert.ok(truck.d < s.d);
  for (let i = 0; i < 80; i++) {
    s.step(true, false, 0);
    clear(s);
  }
  assert.ok(truck.v > 0);
});
test('rear contact follows the lead car. A side hit does not cross it', () => {
  const s = new Drive();
  s.start();
  const truck = s.traffic[0];
  s.traffic = [truck];
  s.d = 18;
  s.x = truck.x;
  s.speed = 35;
  for (let i = 0; i < 140; i++) {
    s.step(true, false, 0);
    clear(s);
  }
  assert.equal(s.damage, 1);
  assert.ok(s.d < truck.d);
  s.start();
  s.traffic = [s.traffic[0]];
  s.x = 3.5;
  s.d = 28;
  s.speed = 10;
  for (let i = 0; i < 28; i++) {
    s.step(false, false, 1);
    clear(s);
    assert.ok(s.x < 4);
  }
  assert.equal(s.damage, 1);
});
test('repeated hard turns, throttle and braking never overlap cars, the divider or rails', () => {
  let seed = 8429;
  const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (let run = 0; run < 64; run++) {
    const s = new Drive();
    s.start();
    let turn = 0,
      brake = false;
    for (let i = 0; i < 3300 && s.mode === 'run'; i++) {
      if (i % 39 === 0) {
        turn = Math.floor(random() * 3) - 1;
        brake = random() < 0.21;
      }
      const x = s.x,
        d = s.d;
      s.step(true, brake, turn);
      clear(s);
      assert.ok(
        Math.abs(s.x - x) <= 8.61 / 60 &&
          (s.d >= d || (d > 205 && d < 218 && d - s.d <= 7 / 60)) &&
          s.d - d <= 35.01 / 60,
      );
    }
  }
});

test('recovery reverses into the passing lane and respects braking across the whole barricade', () => {
  for (let x = -1.6; x <= 7.46; x += 0.3) {
    const s = new Drive();
    s.start();
    s.x = x;
    s.d = 216.96;
    s.speed = 30;
    s.step(true, false, 0);
    assert.equal(s.blocked, true);
    const at = s.d;
    for (let i = 0; i < 60; i++) s.step(true, false, 1);
    assert.equal(s.d, at);
    assert.equal(s.x, x);
    s.step(true, false, -1);
    const d = s.d;
    s.step(false, true, 0);
    assert.equal(s.d, d);
    for (let i = 0; i < 700 && s.d < 310; i++) {
      s.step(true, false, 0);
      clear(s);
    }
    assert.ok(s.d > closure.to);
    assert.equal(s.damage, 1);
  }
});
test('time expiring on the finish line does not give a win', () => {
  const s = new Drive();
  s.start();
  s.d = finish - 0.02;
  s.speed = 20;
  s.clock = 1 / 60;
  s.step(true, false, 0);
  assert.equal(s.mode, 'lost');
});
