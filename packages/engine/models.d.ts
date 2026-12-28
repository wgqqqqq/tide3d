import type { Group, AnimationClip } from '@tide3d/three';
import type { Game } from './index.js';
export interface GameModel {
  readonly scene: Group;
  readonly animations: readonly AnimationClip[];
  readonly current: string | undefined;
  /** Repeat calls keep the same clip running. Fade duration is in seconds. */
  play(name: string, options?: { fade?: number }): this;
  stop(): this;
  /** Stop the mixer, detach the imported scene and release its owned resources. */
  dispose(): void;
}
export class Models {
  constructor(game: Game);
  /** Parse a self-contained GLB with the pinned game-host GLTFLoader. */
  load(bytes: ArrayBuffer | Uint8Array): Promise<GameModel>;
}
