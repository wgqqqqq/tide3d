// One-shot effects. Native and browser hosts share a linearly swept sine and
// a short attack followed by a linear decay. The simulation never waits for I/O.
const cues = {
  pickup: [760, 1420, 0.13],
  switch: [420, 250, 0.07],
  portal: [180, 960, 0.36],
  hit: [220, 58, 0.17],
  win: [480, 1640, 0.48],
  jump: [230, 580, 0.13],
};
const waves = ['sine', 'sawtooth', 'square', 'noise'];
const gestures = ['keydown', 'pointerdown', 'pointerup'];

// Resolve Object3D poses at emission time. No per-frame sound source list.
function pose(value) {
  if (value?.isObject3D) {
    value.updateWorldMatrix(true, false);
    const m = value.matrixWorld.elements;
    const length = Math.hypot(m[0], m[1], m[2]);
    if (!(length > 0)) throw new RangeError('Expected a nonzero listener axis');
    return [m[12], m[13], m[14], m[0] / length, m[1] / length, m[2] / length];
  }
  const [x, y, z] = Array.isArray(value) ? value : [value?.x, value?.y, value?.z];
  if (![x, y, z].every(Number.isFinite)) throw new TypeError('Expected a finite audio position');
  return [x, y, z, 1, 0, 0];
}

export class GameAudio {
  #sounds = new Map();
  #scoped = new Map();
  #context;
  #voices = new Map();
  #layers = [];
  #started = false;
  #disposed = false;
  #live() {
    if (this.#disposed) throw Error('Audio disposed');
  }
  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    try { this.stop(); } finally {
      this.#sounds.clear();
      this.#scoped.clear();
    }
  }
  #muted = false;

  constructor(listener = [0, 0, 0]) {
    this.listener = listener;
    for (const [name, [frequency, endFrequency, duration]] of Object.entries(cues))
      this.define(name, { frequency, endFrequency, duration });
  }

  define(name, { frequency, endFrequency = frequency, duration = 0.12, volume = 0.12 }) {
    this.#live();
    if (typeof name !== 'string' || !name.trim()) throw new TypeError('Expected a sound name');
    if (
      ![frequency, endFrequency, duration, volume].every(Number.isFinite) ||
      Math.min(frequency, endFrequency) < 20 ||
      Math.max(frequency, endFrequency) > 16000 ||
      duration < 0.01 ||
      duration > 2 ||
      volume < 0 ||
      volume > 1
    )
      throw new RangeError('Expected 20–16000 Hz, 0.01–2 seconds and volume 0–1');
    this.#sounds.set(name, { frequency, endFrequency, duration, volume });
    return this;
  }

  // A packaged byte view is decoded once, even before a user gesture. On
  // native hosts the result is a callable handle retaining shared Rust PCM.
  #decode(name, bytes, { volume = 1 } = {}) {
    this.#live();
    if (typeof name !== 'string' || !name.trim()) throw new TypeError('Expected a sound name');
    if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > 8388616)
      throw new RangeError('TIDE_WAV: expected at most 8 MiB of WAV data plus the RIFF header');
    if (!Number.isFinite(volume) || volume < 0 || volume > 1)
      throw new RangeError('Expected volume 0–1');
    const host = globalThis.__tideHost;
    if (!host?.decodeSample) throw Error('TIDE_WAV: rebuild the Tide3D game host');
    try {
      const sample = host.decodeSample(bytes);
      if (
        host.native
          ? typeof sample !== 'function'
          : !(sample instanceof Float32Array && sample.length)
      )
        throw Error('invalid decoded sample');
      return { volume, sample };
    } catch (cause) {
      throw new Error('TIDE_WAV: ' + name + ' ' + String(cause), { cause });
    }
  }

  load(name, bytes, options) {
    this.#sounds.set(name, this.#decode(name, bytes, options));
    return this;
  }

  // Incoming builders run before the outgoing level is disposed. Keep
  // independent bindings so either one can retire or roll back by identity.
  mountSample(name, bytes, options) {
    const cue = this.#decode(name, bytes, options);
    const stack = this.#scoped.get(name) ?? [];
    this.#scoped.set(name, stack);
    stack.push(cue);
    return () => {
      const index = stack.indexOf(cue);
      if (index < 0) return;
      stack.splice(index, 1);
      if (!stack.length) this.#scoped.delete(name);
      cue.sample.stop?.();
      for (const [node, sound] of this.#voices) {
        if (sound !== cue) continue;
        node.stop();
        this.#voices.delete(node);
      }
    };
  }

  remove(name) {
    return this.#sounds.delete(name);
  }

  playAt(name, source, { volume = 1, distance = 1 } = {}) {
    if (
      !Number.isFinite(distance) ||
      distance <= 0 ||
      !Number.isFinite(volume) ||
      volume < 0 ||
      volume > 1
    )
      throw new RangeError('Expected positive reference distance and volume 0–1');
    const [x, y, z] = pose(source);
    const [lx, ly, lz, rx, ry, rz] = pose(this.listener);
    const dx = x - lx,
      dy = y - ly,
      dz = z - lz;
    const d = Math.hypot(dx, dy, dz);
    const pan = (dx * rx + dy * ry + dz * rz) / Math.max(d, distance);
    return this.play(name, {
      pan: Math.max(-1, Math.min(1, pan)),
      volume: volume / (1 + d / distance),
    });
  }

  get muted() {
    return this.#muted;
  }
  set muted(value) {
    this.#muted = !!value;
    if (this.#muted) this.#silence();
  }

  // Only trusted gestures can open the device. A later gesture retries after
  // an interruption. The browser is free to deny audio even then.
  #unlock = (event) => {
    if (!event.isTrusted || this.#muted) return;
    try {
      this.#context ??= new globalThis.AudioContext();
      if (this.#context.state !== 'running') this.#context.resume().catch(() => {});
    } catch {
      /* No output device. */
    }
  };
  start() {
    this.#live();
    if (this.#started || globalThis.__tideAgent) return;
    this.#started = true;
    if (!globalThis.__tideHost?.native && globalThis.AudioContext)
      for (const event of gestures) globalThis.addEventListener?.(event, this.#unlock, true);
    globalThis.addEventListener?.('blur', this.#silence);
  }

  play(name, { volume: gainScale = 1, pan = 0 } = {}) {
    const cue = this.#scoped.get(name)?.at(-1) ?? this.#sounds.get(name);
    if (!cue) throw new RangeError('Unknown sound ' + name);
    if (
      !Number.isFinite(gainScale) ||
      gainScale < 0 ||
      gainScale > 1 ||
      !Number.isFinite(pan) ||
      Math.abs(pan) > 1
    )
      throw new RangeError('Expected volume 0–1 and pan -1..1');
    const volume = cue.volume * gainScale;
    if (!this.#started || this.#muted || !volume) return false;
    const { frequency, endFrequency, duration, sample } = cue;
    const host = globalThis.__tideHost;
    if (host?.native) {
      if (sample) return sample(volume, pan);
      return (
        (pan === 0
          ? host.playSound?.(frequency, endFrequency, duration, volume)
          : host.playSound?.(frequency, endFrequency, duration, volume, pan)) ?? false
      );
    }
    const ctx = this.#context;
    if (ctx?.state !== 'running') return false;
    if (this.#voices.size >= 8) {
      const oldest = this.#voices.keys().next().value;
      oldest.stop();
      this.#voices.delete(oldest);
    }
    const gain = ctx.createGain(),
      t = ctx.currentTime;
    let node;
    if (sample) {
      if (!cue.buffer) {
        const buffer = ctx.createBuffer(1, sample.length, 48000);
        buffer.getChannelData(0).set(sample);
        cue.buffer = buffer;
      }
      node = ctx.createBufferSource();
      node.buffer = cue.buffer;
      gain.gain.value = volume;
    } else {
      node = ctx.createOscillator();
      node.frequency.setValueAtTime(frequency, t);
      node.frequency.linearRampToValueAtTime(endFrequency, t + duration);
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(volume, t + 0.004);
      gain.gain.linearRampToValueAtTime(0, t + duration);
    }
    node.connect(gain);
    const panner = ctx.createStereoPanner();
    // Match Rust's square-root channel gains via the Web Audio pan angle.
    panner.pan.value = (2 * Math.asin(pan)) / Math.PI;
    gain.connect(panner);
    panner.connect(ctx.destination);
    node.onended = () => {
      this.#voices.delete(node);
      node.disconnect();
      gain.disconnect();
      panner.disconnect();
    };
    this.#voices.set(node, cue);
    node.start(t);
    if (!sample) node.stop(t + duration);
    return true;
  }

  // One ordered packet per update. Layer i keeps its phase when the wave
  // type is unchanged. An empty packet releases the bank but leaves cues alone.
  sustain(layers) {
    if (!Array.isArray(layers) || layers.length > 8)
      throw new RangeError('Expected up to eight sound layers');
    const packet = new Float32Array(layers.length * 4);
    for (let i = 0; i < layers.length; i++) {
      const { wave = 'sine', frequency, volume = 0.1, cutoff = 16000 } = layers[i];
      const type = waves.indexOf(wave);
      if (
        type < 0 ||
        ![frequency, volume, cutoff].every(Number.isFinite) ||
        frequency < 20 ||
        frequency > 16000 ||
        volume < 0 ||
        volume > 1 ||
        cutoff < 20 ||
        cutoff > 20000
      )
        throw new RangeError('Expected a waveform, 20–16000 Hz, volume 0–1 and 20–20000 Hz cutoff');
      packet.set([type, frequency, volume, cutoff], i * 4);
    }
    if (!this.#started || this.#muted) return false;
    if (globalThis.__tideHost?.native)
      return globalThis.__tideHost.sustainSounds?.(packet) ?? false;
    const ctx = this.#context;
    if (!ctx) return false;
    if (layers.length && ctx.state !== 'running') return false;
    const time = ctx.currentTime;
    while (this.#layers.length > layers.length) this.#layers.pop().stop();
    for (let i = 0; i < layers.length; i++) {
      const [type, hz, volume, cutoff] = packet.subarray(i * 4, i * 4 + 4);
      const wave = waves[type];
      if (this.#layers[i]?.wave !== wave) {
        this.#layers[i]?.stop();
        const gain = ctx.createGain();
        const filter = ctx.createBiquadFilter();
        gain.gain.value = 0;
        let source;
        if (wave === 'noise') {
          source = ctx.createBufferSource();
          source.buffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
          const pcm = source.buffer.getChannelData(0);
          for (let n = 0; n < pcm.length; n++) pcm[n] = Math.random() * 2 - 1;
          source.loop = true;
          filter.type = 'bandpass';
          filter.frequency.value = hz;
        } else {
          source = ctx.createOscillator();
          source.type = wave;
          source.frequency.value = hz;
          filter.type = 'lowpass';
          filter.frequency.value = cutoff;
        }
        source.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);
        source.start(time);
        this.#layers[i] = {
          wave,
          source,
          filter,
          gain,
          stop() {
            source.stop();
            source.disconnect();
            filter.disconnect();
            gain.disconnect();
          },
        };
      }
      const { source, filter, gain } = this.#layers[i];
      gain.gain.setTargetAtTime(volume * Math.SQRT1_2, time, 0.007);
      if (wave !== 'noise') source.frequency.setTargetAtTime(hz, time, 0.02);
      filter.frequency.setTargetAtTime(wave === 'noise' ? hz : cutoff, time, 0.015);
    }
    return true;
  }

  #silence = () => {
    for (const layer of this.#layers) layer.stop();
    this.#layers.length = 0;
    for (const node of this.#voices.keys()) node.stop();
    this.#voices.clear();
    if (this.#started) globalThis.__tideHost?.stopSounds?.();
  };
  stop() {
    if (!this.#started) return;
    for (const event of gestures) globalThis.removeEventListener?.(event, this.#unlock, true);
    globalThis.removeEventListener?.('blur', this.#silence);
    this.#silence();
    this.#started = false;
    this.#context?.close().catch(() => {});
    this.#context = undefined;
  }
}
