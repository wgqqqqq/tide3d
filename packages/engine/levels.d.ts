import type { DetailLevels } from './detail.js';
import type { Object3D, Group } from '@tide3d/three';
import type { Game, Body, BoxBodyOptions, GameAssets, GameInput } from './index.js';
import type { Actor, ActorOptions } from './gameplay.js';
import type { NPC, NPCOptions } from './npc.js';
import type { Progress } from './progress.js';

export interface Level {
  readonly name: string;
  readonly root: Group;
  readonly assets: GameAssets;
  /** Static meshes here update immediately before Game.render(). */
  readonly detail: DetailLevels;
  add(...objects: Object3D[]): this;
  /** Associate an ID and optional tags without changing the object or its parent. */
  register<T extends Object3D>(id: string, object: T, tags?: readonly string[]): T;
  /** Lookups during construction see this level. Game lookups switch only on commit. */
  find(id: string): Object3D | undefined;
  query(tag: string): Object3D[];
  /** Detached index for inspectors. Only the Object3D keys are shared. */
  objectIndex(): Map<Object3D, { gameIds: string[]; tags: string[] }>;
  /** Attach a level-owned NPC identified by a stable gameplay ID. */
  npc<T extends Object3D>(id: string, object: T, options: NPCOptions): NPC<T>;
  /** Register once per level. Callbacks run synchronously. Restore receives a detached JSON value on registration. */
  persist<T>(id: string, hooks: { save(): T; restore(data: T): void }): void;
  /** Mount optional content synchronously when ready. Resolves false after exit, without cancelling shared loads. */
  whenReady<T>(resource: T | PromiseLike<T>, mount: (value: T) => void): Promise<boolean>;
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
  constructor(game: Game, progress?: Progress);
  readonly detail: DetailLevels | undefined;
  readonly current: string | undefined;
  find(id: string): Object3D | undefined;
  query(tag: string): Object3D[];
  /** Detached index for inspectors. Only the Object3D keys are shared. */
  objectIndex(): Map<Object3D, { gameIds: string[]; tags: string[] }>;
  add(name: string, build: (level: Level) => void | (() => void)): this;
  go(name: string): void;
  clear(): void;
}
