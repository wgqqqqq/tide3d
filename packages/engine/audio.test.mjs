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
    assert.equal(audio.sustain([{ frequency: 220 }]), false);
    audio.stop();
  } finally {
    delete globalThis.__tideHost;
    delete globalThis.__tideAgent;
  }
});

test('sustained layers update in one bounded typed packet and release independently from cues', () => {
  const calls = [];
  globalThis.__tideHost = {
    native: true,
    playSound: () => true,
    sustainSounds(packet) {
      calls.push(packet);
      return true;
    },
  };
  try {
    const bank = new GameAudio();
    assert.equal(bank.sustain([]), false);
    bank.start();
    const layers = [
      { wave: 'sawtooth', frequency: 100, volume: 0.125, cutoff: 1400 },
      { wave: 'noise', frequency: 300, volume: 0.25 },
    ];
    assert.equal(bank.sustain(layers), true);
    assert.deepEqual(calls[0], new Float32Array([1, 100, 0.125, 1400, 3, 300, 0.25, 16000]));
    for (const bad of [
      { wave: 'triangle' },
      { frequency: NaN },
      { volume: -1 },
      { cutoff: 99_000 },
    ])
      assert.throws(() => bank.sustain([{ frequency: 100, ...bad }]), RangeError);
    assert.throws(() => bank.sustain(Array(9).fill({ frequency: 100 })), RangeError);
    assert.equal(calls.length, 1);
    bank.sustain([]);
    assert.equal(calls[1].length, 0);
    assert.equal(bank.play('hit'), true);
    bank.muted = true;
    assert.equal(bank.sustain(layers), false);
    bank.stop();
    assert.equal(bank.sustain(layers), false);
    assert.equal(calls.length, 2);
  } finally {
    delete globalThis.__tideHost;
  }
});

test('Web Audio reuses sustained sources until a layer changes type or is released', () => {
  const listeners = new Map();
  const voices = [];
  const param = () => ({
    setTargetAtTime(v) {
      this.value = v;
    },
  });
  const node = () => ({
    connect() {},
    disconnect() {},
    frequency: param(),
    gain: param(),
    start() {
      voices.push(this);
    },
    stop() {
      this.stopped = true;
    },
  });
  globalThis.addEventListener = (name, fn) => listeners.set(name, fn);
  globalThis.removeEventListener = (name) => listeners.delete(name);
  globalThis.AudioContext = class {
    state = 'running';
    sampleRate = 48000;
    currentTime = 1;
    createGain = node;
    createBiquadFilter = node;
    createOscillator = node;
    createBufferSource = node;
    createBuffer() {
      return { getChannelData: () => new Float32Array(32) };
    }
    async close() {}
  };
  try {
    const bank = new GameAudio();
    bank.start();
    listeners.get('keydown')({ isTrusted: false });
    assert.equal(bank.sustain([{ frequency: 110 }]), false);
    listeners.get('keydown')({ isTrusted: true });
    assert.equal(bank.sustain([{ frequency: 110 }]), true);
    bank.sustain([{ frequency: 220 }, { frequency: 340, wave: 'square' }]);
    assert.equal(voices.length, 2);
    assert.equal(voices[0].frequency.value, 220);
    bank.sustain([{ frequency: 110, wave: 'noise' }]);
    assert.equal(voices.length, 3);
    assert(voices[0].stopped && voices[1].stopped && voices[2].loop);
    listeners.get('blur')();
    assert(voices[2].stopped);
    bank.sustain([{ frequency: 400 }]);
    bank.sustain([]);
    assert(voices[3].stopped);
    bank.stop();
    assert.equal(listeners.size, 0);
  } finally {
    delete globalThis.AudioContext;
    delete globalThis.addEventListener;
    delete globalThis.removeEventListener;
  }
});
