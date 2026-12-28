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

export class GameAudio {
  #sounds = new Map();
  #context;
  #voices = new Set();
  #layers = [];
  #started = false;
  #muted = false;

  constructor() {
    for (const [name, [frequency, endFrequency, duration]] of Object.entries(cues))
      this.define(name, { frequency, endFrequency, duration });
  }

  define(name, { frequency, endFrequency = frequency, duration = 0.12, volume = 0.12 }) {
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
    if (this.#started || globalThis.__tideAgent) return;
    this.#started = true;
    if (!globalThis.__tideHost?.native && globalThis.AudioContext)
      for (const event of gestures) globalThis.addEventListener?.(event, this.#unlock, true);
    globalThis.addEventListener?.('blur', this.#silence);
  }

  play(name) {
    const cue = this.#sounds.get(name);
    if (!cue) throw new RangeError('Unknown sound ' + name);
    if (!this.#started || this.#muted || !cue.volume) return false;
    const { frequency, endFrequency, duration, volume } = cue;
    const host = globalThis.__tideHost;
    if (host?.native) return host.playSound?.(frequency, endFrequency, duration, volume) ?? false;
    const ctx = this.#context;
    if (ctx?.state !== 'running') return false;
    if (this.#voices.size >= 8) {
      const oldest = this.#voices.values().next().value;
      oldest.stop();
      this.#voices.delete(oldest);
    }
    const node = ctx.createOscillator(),
      gain = ctx.createGain(),
      t = ctx.currentTime;
    node.frequency.setValueAtTime(frequency, t);
    node.frequency.linearRampToValueAtTime(endFrequency, t + duration);
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(volume * Math.SQRT1_2, t + 0.004);
    gain.gain.linearRampToValueAtTime(0, t + duration);
    node.connect(gain);
    gain.connect(ctx.destination);
    node.onended = () => {
      this.#voices.delete(node);
      node.disconnect();
      gain.disconnect();
    };
    this.#voices.add(node);
    node.start(t);
    node.stop(t + duration);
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
    for (const node of this.#voices) node.stop();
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
