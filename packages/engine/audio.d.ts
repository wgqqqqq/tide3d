export interface SoundOptions {
  /** Start frequency in Hz (20–16000). */
  frequency: number;
  /** End frequency in Hz. Defaults to the start frequency. */
  endFrequency?: number;
  /** Duration in seconds (0.01–2). Defaults to 0.12. */
  duration?: number;
  /** Linear amplitude (0–1). Defaults to 0.12. */
  volume?: number;
}

export interface SoundLayer {
  wave?: 'sine' | 'square' | 'sawtooth' | 'noise';
  /** Oscillator pitch or noise band centre in Hz (20–16000). */
  frequency: number;
  /** Level in [0,1], default 0.1. */
  volume?: number;
  /** Low-pass cutoff for oscillators in Hz (20–20000). */
  cutoff?: number;
}

export class GameAudio {
  muted: boolean;
  define(name: string, options: SoundOptions): this;
  /** True for a queued effect. This does not measure speaker output. */
  play(name: string): boolean;
  /** Update up to eight sustained voices by index. Pass [] to release them. */
  sustain(layers: readonly SoundLayer[]): boolean;
  /** Managed by Game.start() and Game.stop(). */
  start(): void;
  stop(): void;
}
