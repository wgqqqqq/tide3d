import type { Object3D } from '@tide3d/three';
import type { Game } from './index.js';
export interface Actor<T extends Object3D = Object3D> {
  readonly object: T;
  paused: boolean;
  remove(): void;
}
export class Actors {
  constructor(game: Game);
  add<T extends Object3D>(
    object: T,
    options?: {
      path?: ReadonlyArray<readonly [number, number, number]>;
      speed?: number;
      radius?: number;
      onInteract?: (player: Object3D, actor: Actor<T>) => void;
    },
  ): Actor<T>;
  interact(player: Object3D): boolean;
}
export class GameAssets {
  load<T>(key: string, loader: () => T): T;
  spawn<T extends Object3D>(key: string, create: () => T): T;
  release(key: string): boolean;
  clear(): void;
}
