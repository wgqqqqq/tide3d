import assert from 'node:assert/strict';
import test from 'node:test';
import { GameAudio } from './audio.js';

test('presets and custom effects use one bounded request each', () => {
  const calls = [];
  let stops = 0;
  globalThis.__tideHost = {
    native: true,
    playSound: (...args) => !!calls.push(args),
    stopSounds: () => stops++,
  };
  try {
    const audio = new GameAudio();
    assert.equal(audio.play('portal'), false);
    audio.start();
    for (const cue of ['switch', 'hit', 'pickup', 'jump', 'portal', 'win'])
      assert.equal(audio.play(cue), true);
    audio.define('sonar', { frequency: 380, duration: 0.14, volume: 0.05 });
    assert.ok(audio.play('sonar'));
    assert.deepEqual(calls.at(-1), [380, 380, 0.14, 0.05]);
    audio.muted = true;
    assert.equal(stops, 1);
    assert.equal(audio.play('hit'), false);
    assert.equal(calls.length, 7);
    audio.muted = false;
    audio.stop();
    assert.equal(audio.play('pickup'), false);
    assert.equal(stops, 2);
    audio.start();
    assert.equal(audio.play('hit'), true);
    audio.stop();
  } finally {
    delete globalThis.__tideHost;
  }
});

test('sound definitions validate before dispatch and missing devices stay silent', () => {
  const audio = new GameAudio();
  assert.throws(() => audio.play('missing'), RangeError);
  assert.throws(() => audio.define('', { frequency: 300 }), TypeError);
  for (const bad of [{ duration: 0 }, { frequency: Infinity }, { endFrequency: 1 }, { volume: -1 }])
    assert.throws(() => audio.define('hit', { frequency: 200, ...bad }), RangeError);
  audio.start();
  assert.equal(audio.play('hit'), false);
  audio.stop();
});

test('headless game does not open the audio device', () => {
  globalThis.__tideAgent = true;
  globalThis.__tideHost = { native: true, playSound: () => assert.fail('unexpected output') };
  try {
    const audio = new GameAudio();
    audio.start();
    assert.equal(audio.play('pickup'), false);
    audio.stop();
  } finally {
    delete globalThis.__tideHost;
    delete globalThis.__tideAgent;
  }
});
