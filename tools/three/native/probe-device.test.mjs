import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateReceipt, validateProbe } from './probe-device.mjs';
import { select } from '../../compare/devices.mjs';
test('hardware runs reject simulated, unknown and unavailable devices', () => {
  for (const [kind, state] of [
    ['emulator', 'device'],
    ['simulator', 'Booted'],
    ['unknown', 'device'],
    ['physical', 'unavailable'],
  ])
    assert.throws(() => select([{ kind, state, id: 'x', platform: 'ios' }], 'x', true));
});
test('one-shot replay rejects stale names, tickets, manifests, backend and sample counts', () => {
  const expected = { ticket: 'new', name: 'entry', sha256: 'id' };
  validateReceipt(expected, expected);
  for (const k of Object.keys(expected))
    assert.throws(() => validateReceipt({ ...expected, [k]: 'old' }, expected));
  const good = {
    name: 'entry',
    backend: 'Metal',
    width: 640,
    height: 400,
    warmup: 6,
    frames: 36,
    cpu: Array(30).fill(1),
    completion: Array(30).fill(2),
    trace: Array(36),
    draws: 1,
    instances: 1,
    debug: false,
  };
  validateProbe(good, 'ios', 'entry');
  assert.throws(() => validateProbe(good, 'android', 'entry'));
  assert.throws(() => validateProbe({ ...good, cpu: [] }, 'ios', 'entry'));
});
