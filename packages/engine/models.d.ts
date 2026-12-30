import type { Group } from '@tide3d/three';
import type { AnimationPlayer } from './animation.js';

export type {
  AnimationMarker,
  AnimationState,
  AnimatorOptions,
  BoneMount,
  ModelAnimator,
} from './animation.js';

export interface GameModel extends AnimationPlayer<Group> {
  /** Copy the imported hierarchy and pose, sharing geometry, materials and clips. New mixer, no attachments. */
  clone(): GameModel;
  /** Stop the player, detach the model and release its owned resources. */
  dispose(): void;
}
export class Models {
  dispose(): void;
  /** Omit the clock to drive each loaded model with update(seconds). */
  constructor(subscribe?: (sample: (delta: number) => void) => () => void);
  /** Parse a self-contained GLB with the pinned game-host GLTFLoader. */
  load(bytes: ArrayBuffer | Uint8Array): Promise<GameModel>;
}
