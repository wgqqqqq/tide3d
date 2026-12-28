import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRaceAudio } from './race-audio.js';

test('native driving changes pitch, filters, wind and tyre sound. Pause, mute and finish silence the motor', () => {
  const sustained = [],
    effects = [];
  let closed = 0,
    frames = 0;
  globalThis.__tideHost = {
    native: true,
    playSound(...args) {
      effects.push(args);
      return true;
    },
    stopSounds() {
      closed++;
    },
    sustainSounds(packet) {
      sustained.push(packet);
      return true;
    },
    soundStatus() {
      return { running: !!frames, writtenFrames: frames, nonSilentFrames: frames, failures: 0 };
    },
  };
  try {
    const engine = { audio: { destroy() {} }, timer: { state: 'ready' } };
    const sound = createRaceAudio(engine);
    assert.equal(sound.update({ phase: 'menu' }), false);
    engine.audio.update(900, 0, false, 0);
    assert.equal(sustained.length, 0);
    sound.unlock();
    // Being able to queue a sound doesn't prove the device has started.
    const first = { phase: 'countdown', countdown: 3 };
    assert.equal(sound.update(first), false);
    sound.update(first);
    assert.equal(effects.length, 1);
    engine.audio.playCountdownBeep('go');
    engine.audio.update(900, 0, false, 0);
    frames = 960;
    engine.timer.state = 'running';
    assert(sound.update({ phase: 'racing' }));
    engine.audio.update(5900, 1, true, 42);
    const [idle, fast] = sustained;
    assert.equal(fast.length, 24);
    for (const n of [1, 2, 3, 18, 22]) assert(fast[n] > idle[n]);
    engine.audio.playGearShift(true);
    engine.audio.playWallScrape();
    engine.audio.playCheckpointChime();
    assert.deepEqual(sound.stats.events, { tick: 1, go: 1, shift: 1, scrape: 1, pickup: 1 });
    assert.equal(sound.update({ phase: 'paused' }), false);
    assert.equal(closed, 1);
    engine.audio.update(5900, 1, true, 42);
    assert.equal(sustained.length, 2);
    assert.equal(sound.update({ phase: 'racing', muted: true }), false);
    assert(sound.update({ phase: 'racing' }));
    engine.audio.update(3000, 0.5, false, 16);
    engine.timer.state = 'finished';
    engine.audio.playCheckpointChime();
    engine.audio.reset();
    sound.update({ phase: 'finished' });
    assert.equal(sound.stats.events.win, 1);
    assert.equal(sound.stats.nonSilentFrames, 960);
    assert.equal(sustained.at(-1).length, 0);
    sound.dispose();
    engine.audio.destroy();
    sound.dispose();
    assert.equal(sound.stats.ready, false);
  } finally {
    delete globalThis.__tideHost;
  }
});

test('browser keeps the upstream sound engine and forwards controls exactly once', () => {
  const calls = [];
  const upstream = {
    init() {
      this.ctx = { state: 'running', currentTime: 0.5 };
    },
    resume() {},
    reset() {},
    update(...args) {
      calls.push(args);
    },
    setMuted(muted) {
      this.muted = muted;
    },
    playCheckpointChime() {
      calls.push('split');
    },
    destroy() {
      calls.push('close');
    },
  };
  const engine = { audio: upstream, timer: { state: 'running' } };
  const sound = createRaceAudio(engine);
  sound.unlock();
  assert(sound.update({ phase: 'racing' }));
  assert.equal(upstream.muted, false);
  engine.audio.update(2400, 0.45, false, 22);
  engine.audio.playCheckpointChime();
  assert.equal(sound.stats.contextTime, 0.5);
  sound.update({ phase: 'paused' });
  assert.equal(upstream.muted, true);
  engine.audio.update(3000, 0.6, true, 37);
  engine.audio.destroy();
  sound.dispose();
  assert.deepEqual(calls, [[2400, 0.45, false, 22], 'split', 'close']);
});
