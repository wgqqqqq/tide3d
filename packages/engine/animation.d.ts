import type { AnimationClip, Bone, Object3D, Vector3 } from '@tide3d/three';

/** A clip name by itself registers a looping state. */
export type AnimationState =
  | string
  | {
      clip: string;
      once?: boolean;
      /** One-shot only. Overlay the named bone and its descendants over the running loop. */
      mask?: string;
      /** Independent one-shot channel. Requires a mask. Later declared channels take precedence where tracks overlap. */
      layer?: string;
      /** Positive playback rate. Defaults to 1. */
      speed?: number;
      /** Blend time in seconds when entering this state. */
      fade?: number;
      /** Only a higher priority can interrupt a one-shot. Defaults to 0. */
      priority?: number;
      /** Named cues at normalized clip positions in [0, 1]. */
      markers?: Readonly<Record<string, number>>;
    };

export interface AnimationMarker<State extends string = string> {
  state: State;
  marker: string;
  /** The configured cue position, even when the tick crosses several cues. */
  progress: number;
}

export interface AnimatorOptions<Base extends string = string, Once extends string = string> {
  /** Defaults to the first looping state. */
  initial?: Base;
  /** Default blend time in seconds. Defaults to 0.1. */
  fade?: number;
  /** Fires for each naturally completed one-shot after it starts fading out. */
  onFinish?: (name: Once) => void;
  onMarker?: (event: AnimationMarker<Base | Once>) => void;
}

export interface ModelAnimator<Base extends string = string, Once extends string = string> {
  readonly state: Base | Once;
  readonly base: Base;
  /** Normalized position within the current iteration. */
  readonly progress: number;
  /** Normalized time for an active state on any layer. Fading-out takes are excluded. */
  progressOf(name: Base | Once): number | undefined;
  /** Change the loop to play now or when the current one-shot ends. */
  set(name: Base): boolean;
  /** Returns false when an equal or higher priority one-shot is playing. */
  trigger(name: Once): boolean;
  /** Stop this animator while keeping the model available for another level. */
  dispose(): void;
}

type LoopNames<T> = {
  [K in keyof T]: T[K] extends { once: true } ? never : K;
}[keyof T] &
  string;
type OnceNames<T> = {
  [K in keyof T]: T[K] extends string | { clip: string; once?: false } ? never : K;
}[keyof T] &
  string;

export interface BoneMount {
  dispose(): void;
}

/** An independent pose player. The caller retains ownership of the root and its resources. */
export class AnimationPlayer<T extends Object3D = Object3D> {
  constructor(root: T, clips: readonly AnimationClip[]);
  readonly scene: T;
  readonly animations: readonly AnimationClip[];
  readonly current: string | undefined;
  /** Manually sample by elapsed seconds. A host-driven player rejects this call. */
  update(delta: number): this;
  /** Find an imported bone by name. Throws on an unknown name. */
  bone(name: string): Bone;
  /** Solve the last two links toward a world-space goal. Returns false when clamped. Call after animation each tick. */
  reach(end: string, target: Vector3, options?: { pole?: Vector3 }): boolean;
  /** Restore the uncorrected pose. Also done automatically before mixer updates. */
  resetReach(): void;
  /** Parent an object using its current local transform. Disposal detaches it, preserving resources. */
  mount(name: string, object: Object3D): BoneMount;
  /** Start an animator. Replaces prior playback on this model. */
  animator<T extends Record<string, AnimationState>>(
    states: T,
    options?: AnimatorOptions<LoopNames<T>, OnceNames<T>>,
  ): ModelAnimator<LoopNames<T>, OnceNames<T>>;
  /** Repeat calls keep the same clip running. Fade duration is in seconds. */
  play(name: string, options?: { fade?: number }): this;
  stop(): this;
  /** Stop sampling, detach external mounts and restore the original pose. */
  dispose(): void;
}
