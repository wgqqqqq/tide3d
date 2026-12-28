import type { Object3D, Group } from '@tide3d/three';
import type { Game, Body, BoxBodyOptions, GameAssets, GameInput } from './index.js';
import type { Actor, ActorOptions } from './gameplay.js';

export interface Level {
  readonly name: string;
  readonly root: Group;
  readonly assets: GameAssets;
  add(...objects: Object3D[]): this;
  /** Associate an ID and optional tags without changing the object or its parent. */
  register<T extends Object3D>(id: string, object: T, tags?: readonly string[]): T;
  /** Lookups during construction see this level. Game lookups switch only on commit. */
  find(id: string): Object3D | undefined;
  query(tag: string): Object3D[];
  /** Detached index for inspectors. Only the Object3D keys are shared. */
  objectIndex(): Map<Object3D, { gameIds: string[]; tags: string[] }>;
  /** Add a visual actor and remove its behaviour on exit. Keeps nested children in place. */
  actor<T extends Object3D>(object: T, options?: ActorOptions<T>): Actor<T>;
  /** Listen for an input press until manually stopped or until this level exits. */
  onInput: GameInput['on'];
  body<T extends Object3D>(object: T, options: BoxBodyOptions): Body<T>;
  onTick(callback: (step: { tick: number; delta: number }) => void): () => void;
  onLeave(cleanup: () => void): void;
  own<T extends { dispose(): void }>(resource: T): T;
}

export class Levels {
  constructor(game: Game);
  readonly current: string | undefined;
  find(id: string): Object3D | undefined;
  query(tag: string): Object3D[];
  /** Detached index for inspectors. Only the Object3D keys are shared. */
  objectIndex(): Map<Object3D, { gameIds: string[]; tags: string[] }>;
  add(name: string, build: (level: Level) => void | (() => void)): this;
  go(name: string): void;
  clear(): void;
}
