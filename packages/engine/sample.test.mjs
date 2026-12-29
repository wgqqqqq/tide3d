import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { GameAudio } from './audio.js';
import { Group, Vector3 } from '../../target/tide3d-three/index.js';
import { initSync, decodeSample } from '../../target/tide3d-three/backend.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
const wav = readFileSync(new URL('../../examples/ramp-yard/clack.wav', import.meta.url));
test('decode once, track parent poses, attenuate and release the native handle', () => {
  const calls = [];
  let decodes = 0;
  globalThis.__tideHost = {
    native: true,
    decodeSample(bytes) {
      assert.equal(decodeSample(bytes).length, 12000);
      decodes++;
      return (...args) => !!calls.push(args);
    },
  };
  try {
    const base = new Group(),
      listener = new Group(),
      source = new Group();
    base.position.set(3, 0, 0);
    base.add(listener);
    source.position.set(4, 0, 0);
    const bank = new GameAudio(listener).load('click', wav, { volume: 0.5 });
    assert.equal(bank.play('click'), false);
    bank.start();
    assert.ok(bank.playAt('click', source));
    base.rotation.y = Math.PI;
    assert.ok(bank.playAt('click', new Vector3(4, 0, 0), { volume: 0.5 }));
    assert.throws(() => bank.load('click', new Uint8Array([1])), /TIDE_WAV/);
    assert.ok(bank.play('click', { pan: 0 }));
    assert.deepEqual(calls, [
      [0.25, 1],
      [0.125, -1],
      [0.5, 0],
    ]);
    assert.equal(decodes, 1);
    assert.throws(() => bank.play('click', { pan: 2 }), RangeError);
    assert.throws(() => bank.playAt('click', [1, 2, 3], { distance: 0 }), RangeError);
    assert.throws(() => bank.playAt('click', [0, 0, NaN]), TypeError);
    assert.ok(bank.remove('click'));
    assert.equal(bank.remove('click'), false);
    assert.throws(() => bank.play('click'), /Unknown sound/);
    bank.stop();
  } finally {
    delete globalThis.__tideHost;
  }
});
test('browser host caches 48 kHz PCM, gates playback and places each source independently', () => {
  const events = new Map(),
    sources = [],
    pans = [],
    gains = [];
  globalThis.__tideHost = { decodeSample };
  globalThis.addEventListener = (name, fn) => events.set(name, fn);
  globalThis.removeEventListener = (name) => events.delete(name);
  const node = () => ({
    connect() {},
    disconnect() {},
    start() {},
    stop() {
      this.stopped = true;
    },
  });
  globalThis.AudioContext = class {
    state = 'running';
    currentTime = 4;
    createBuffer(channels, frames, rate) {
      assert.deepEqual([channels, frames, rate], [1, 12000, 48000]);
      const data = new Float32Array(frames);
      return { getChannelData: () => data };
    }
    createBufferSource() {
      const n = node();
      sources.push(n);
      return n;
    }
    createGain() {
      const gain = {};
      gains.push(gain);
      return { ...node(), gain };
    }
    createStereoPanner() {
      const pan = {};
      pans.push(pan);
      return { ...node(), pan };
    }
    async close() {}
  };
  try {
    const bank = new GameAudio().load('click', Uint8Array.from(wav).buffer);
    bank.start();
    events.get('keydown')({ isTrusted: false });
    assert.equal(bank.play('click'), false);
    events.get('keydown')({ isTrusted: true });
    assert.ok(bank.playAt('click', [-2, 0, 0], { distance: 2 }));
    assert.ok(bank.play('click', { pan: 0.5, volume: 0.125 }));
    assert.equal(sources[0].buffer, sources[1].buffer);
    assert.ok(sources[0].buffer.getChannelData(0).some((v) => v > 0.05));
    assert.deepEqual(
      gains.map((p) => p.value),
      [0.5, 0.125],
    );
    assert.equal(pans[0].value, -1);
    assert.ok(Math.abs(pans[1].value - 1 / 3) < 1e-7);
    const release = bank.mountSample('click', wav);
    assert.ok(bank.play('click'));
    assert.ok(bank.play('click'));
    release();
    release();
    assert.ok(sources[2].stopped && sources[3].stopped);
    assert.ok(!sources[0].stopped && !sources[1].stopped);
    assert.ok(bank.play('click'));
    assert.equal(sources[4].buffer, sources[0].buffer);
    bank.remove('click');
    assert.ok(!sources[0].stopped);
    sources[0].onended();
    bank.stop();
    assert.ok(!sources[0].stopped && sources[1].stopped);
  } finally {
    delete globalThis.__tideHost;
    delete globalThis.AudioContext;
    delete globalThis.addEventListener;
    delete globalThis.removeEventListener;
  }
});
