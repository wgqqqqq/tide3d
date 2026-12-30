import type { Object3D, Vector3 } from '@tide3d/three';
export type AudioPoint = Object3D | Vector3 | readonly [number, number, number];
export interface PlaybackOptions {
  volume?: number;
  /** Equal power pan, -1 left through 1 right. */
  pan?: number;
}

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
  dispose(): void;
  constructor(listener?: AudioPoint);
  /** The game's camera by default. World X is right for fixed positions. */
  listener: AudioPoint;
  muted: boolean;
  /** Decode a packaged WAV once. Short mono and stereo effects up to 10 s. */
  load(name: string, bytes: Uint8Array | ArrayBuffer, options?: { volume?: number }): this;
  /** Remove a definition. Already queued voices retain their samples. */
  remove(name: string): boolean;
  /** Sample a position at emission. Amplitude halves at the reference distance (default 1). */
  playAt(
    name: string,
    source: AudioPoint,
    options?: { volume?: number; distance?: number },
  ): boolean;
  define(name: string, options: SoundOptions): this;
  /** True for a queued effect. This does not measure speaker output. */
  play(name: string, options?: PlaybackOptions): boolean;
  /** Update up to eight sustained voices by index. Pass [] to release them. */
  sustain(layers: readonly SoundLayer[]): boolean;
  /** Managed by Game.start() and Game.stop(). */
  start(): void;
  stop(): void;
}
