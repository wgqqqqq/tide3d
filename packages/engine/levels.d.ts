import type { CharacterOptions, CharacterBody, KinematicOptions, KinematicBody } from './index.js';
import type { DetailLevels } from './detail.js';
import type { GamePanel, PanelPlacement } from './ui.js';
import type { Object3D, Group } from '@tide3d/three';
import type { Game, Body, BodyOptions, GameAssets, GameInput } from './index.js';
import type { Actor, ActorOptions } from './gameplay.js';
import type { SceneInstance } from './scene-asset.js';
import type { Progress } from './progress.js';
import type { NavGrid } from './navigation.js';

/** A centred static box, optionally bound to explicit navigation cells. */
export type BarrierOptions = Omit<KinematicOptions, 'size' | 'collider'> & {
  size: readonly [number, number, number];
  enabled?: boolean;
} & (
    | { grid?: never; cells?: never }
    | { grid: NavGrid; cells: readonly (readonly [number, number])[] }
  );
export interface Barrier {
  readonly enabled: boolean;
  /** Changes navigation immediately. Physics changes at the next fixed submission. */
  setEnabled(enabled: boolean): void;
  /** Release both the static box and its navigation occupancy. Safe to repeat. */
  dispose(): void;
}

export interface ZoneOptions {
  /** Parent-local XZ. Evaluated at fixed ticks, before the physics step. */
  center: readonly [number, number];
  radius: number;
  /** Stay inside until crossing this radius. Defaults to radius. */
  exitRadius?: number;
  enabled?: () => boolean;
  onEnter?: () => void;
  onExit?: () => void;
}
/** Resources and callbacks registered here retire together. The level root
 * is borrowed. Use add() for objects that should retire with the component. */
export interface ComponentScope {
  readonly id: string;
  readonly root: Group;
  add(node: Object3D): void;
  register: Level['register'];
  actor: Level['actor'];
  body: Level['body'];
  onTick: Level['onTick'];
  afterPhysics: Level['afterPhysics'];
  onReady: Level['onReady'];
  onInput: Level['onInput'];
  onRelease: Level['onRelease'];
  onLeave: Level['onLeave'];
  own: Level['own'];
  inspect(read: () => unknown): () => void;
  persist<T>(hooks: { save(): T; restore(data: T): void }): void;
  /** Release this instance only, even if another component reuses the ID. */
  dispose(): void;
}

export interface Level {
  /** Install synchronously and return the original model. IDs are local to this level. */
  use<T>(id: string, setup: (scope: ComponentScope) => T extends PromiseLike<unknown> ? never : T): T;
  /** Detach now, including persistence and observers. False if already absent. */
  remove(id: string): boolean;
  readonly name: string;
  readonly root: Group;
  /** Once, after the next committed physics batch including tick 0. Cancelled on leave. */
  onReady(callback: () => void): () => void;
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
  /** First eligible tick may trigger entry. Leaving the level retires the zone silently. */
  zone(id: string, object: Object3D, options: ZoneOptions): { readonly inside: boolean };
  /** Read JSON on demand under snapshot.components. Stops automatically on exit. */
  inspect(id: string, read: () => unknown): () => void;
  /** Register once per level. Callbacks run synchronously. Restore receives a detached JSON value on registration. */
  persist<T>(id: string, hooks: { save(): T; restore(data: T): void }): void;
  /** Mount optional content synchronously when ready. Resolves false after exit, without cancelling shared loads. */
  whenReady<T>(resource: T | PromiseLike<T>, mount: (value: T) => void): Promise<boolean>;
  /** Load and mount an exclusive scene. A late result after exit is released and resolves undefined. */
  loadScene(...args: Parameters<Game['loadScene']>): Promise<SceneInstance | undefined>;
  /** Add a visual actor and remove its behaviour on exit. Keeps nested children in place. */
  actor<T extends Object3D>(object: T, options?: ActorOptions<T>): Actor<T>;
  /** Own, unmount and dispose this panel on exit. The returned function releases it early. */
  mount(panel: GamePanel, bounds?: PanelPlacement): () => void;
  /** Temporarily bind a WAV name for game.audio.play/playAt. Stops its voices on exit. */
  sound(name: string, wav: Uint8Array | ArrayBuffer, options?: { volume?: number }): () => void;
  /** Listen for an input press until manually stopped or until this level exits. */
  onInput: GameInput['on'];
  /** Listen for the last source to release or cancel an action until level exit. */
  onRelease: GameInput['onRelease'];
  character<T extends Object3D>(object: T, options?: CharacterOptions): CharacterBody<T>;
  kinematic<T extends Object3D>(object: T, options?: KinematicOptions): KinematicBody<T>;
  /** Scene nodes and their descendants release barriers when their instance is unloaded. */
  barrier(object: Object3D, options: BarrierOptions): Barrier;
  body<T extends Object3D>(object: T, options: BodyOptions): Body<T>;
  onTick(callback: (step: { tick: number; delta: number }) => void): () => void;
  /** After each fixed tick's physics, events and animation. Cancelled on level exit or failed build. */
  afterPhysics: Game['afterPhysics'];
  /** Synchronous only. A returned promise is reported in the cleanup AggregateError. */
  onLeave<T>(cleanup: () => T extends PromiseLike<unknown> ? never : T): void;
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
