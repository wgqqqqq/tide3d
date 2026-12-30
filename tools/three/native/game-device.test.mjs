import assert from 'node:assert/strict';
import test from 'node:test';
import { validateSession } from './game-device.mjs';
const session = {
  schema: 1,
  gameSha256: 'abc',
  launchUnixMs: 1700000000000,
  width: 1280,
  height: 800,
  presentCalls: 151,
  firstPresentMs: 120,
  firstTouchPresentMs: null,
  peakTouches: 0,
  blurCount: 0,
  elapsedMs: 3000,
  process: { rssKiB: 123456 },
};
test('interactive launch, touch delivery and resume are separate observations', () => {
  assert.deepEqual(validateSession(session, 'abc', session.launchUnixMs), {
    multiTouchDelivered: false,
    presentedAfterBlur: false,
  });
  assert.deepEqual(
    validateSession(
      { ...session, firstTouchPresentMs: 240, peakTouches: 3, blurCount: 1 },
      'abc',
      session.launchUnixMs,
    ),
    { multiTouchDelivered: true, presentedAfterBlur: true },
  );
});
test('each present either requested an animation frame or left the host idle', () => {
  const check = (fields) => validateSession({ ...session, ...fields }, 'abc', session.launchUnixMs);
  check({ idlePresents: 1, animationRequests: 150 });
  check({ idlePresents: 151, animationRequests: 0 });
  assert.throws(() => check({ idlePresents: 1 }));
  assert.throws(() => check({ idlePresents: -1, animationRequests: 152 }));
  assert.throws(() => check({ idlePresents: 1, animationRequests: 151 }));
});
test('reject stale launches, wrong game and inconsistent touch or memory evidence', () => {
  assert.throws(() => validateSession(session, 'xyz', session.launchUnixMs));
  assert.throws(() => validateSession(session, 'abc', session.launchUnixMs + 1));
  for (const change of [
    { peakTouches: 1 },
    { presentCalls: 0 },
    { process: {} },
    { firstTouchPresentMs: 120 },
    { peakTouches: 1, firstTouchPresentMs: 55 },
  ]) {
    assert.throws(() => validateSession({ ...session, ...change }, 'abc', session.launchUnixMs));
  }
});
