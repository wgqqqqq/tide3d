import type { Object3D, Group } from '@tide3d/three';
import type { Game, Body, BoxBodyOptions, GameAssets } from './index.js';

export interface Level {
  readonly name: string;
  readonly root: Group;
  readonly assets: GameAssets;
  add(...objects: Object3D[]): this;
  body<T extends Object3D>(object: T, options: BoxBodyOptions): Body<T>;
  onTick(callback: (step: { tick: number; delta: number }) => void): () => void;
  onLeave(cleanup: () => void): void;
  own<T extends { dispose(): void }>(resource: T): T;
}

export class Levels {
  constructor(game: Game);
  readonly current: string | undefined;
  add(name: string, build: (level: Level) => void | (() => void)): this;
  go(name: string): void;
  clear(): void;
}
