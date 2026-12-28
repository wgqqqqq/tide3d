import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GameSession } from './session.js';

test('loading, restart, results, menu and duplicate input', () => {
  const changes = [];
  const session = new GameSession({
    events: null,
    onChange: (phase, from) => changes.push([phase, from]),
  });
  assert.equal(session.start(), false);
  assert.equal(session.ready(), true);
  assert.equal(session.start(), true);
  assert.equal(session.start(), false);
  assert.equal(session.restart(), true);
  assert.equal(session.finish(), true);
  assert.equal(session.pause(), false);
  assert.equal(session.finish(), false);
  assert.equal(session.menu(), true);
  assert.equal(session.restart(), false);
  assert.deepEqual(changes, [
    ['menu', 'loading'],
    ['playing', 'menu'],
    ['playing', 'playing'],
    ['finished', 'playing'],
    ['menu', 'finished'],
  ]);
});
test('hidden windows pause exactly once and never silently resume', () => {
  const events = Object.assign(new EventTarget(), { document: new EventTarget() });
  let count = 0;
  const s = new GameSession({ events, onChange: () => ++count });
  s.ready();
  s.start();
  events.document.hidden = true;
  events.document.dispatchEvent(new Event('visibilitychange'));
  events.dispatchEvent(new Event('blur'));
  events.dispatchEvent(new Event('focus'));
  assert.equal(s.playing, false);
  assert.equal(count, 3);
  assert.ok(s.resume());
  assert.ok(s.playing);
  events.dispatchEvent(new Event('blur'));
  assert.ok(s.restart());
  assert.equal(count, 6);
  s.dispose();
  s.dispose();
  events.dispatchEvent(new Event('blur'));
  assert.equal(count, 6);
  assert.equal(s.phase, 'disposed');
  assert.equal(s.ready(), false);
});
