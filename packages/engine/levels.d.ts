import type { CharacterOptions, CharacterBody, KinematicOptions, KinematicBody } from './index.js';
import type { DetailLevels } from './detail.js';
import type { GamePanel, PanelPlacement } from './ui.js';
import type { Object3D, Group } from '@tide3d/three';
import type { Game, Body, BodyOptions, GameAssets, GameInput } from './index.js';
import type { Actor, ActorOptions } from './gameplay.js';
import type { Trade, TradeOptions } from './trade.js';
import type { Logistics, LogisticsOptions } from './logistics.js';
import type { Settlement, SettlementOptions } from './settlement.js';
import type { ClockOptions, WorldClock, Escort, EscortOptions } from './world.js';
import type { RPG, RPGOptions } from './rpg.js';
import type { Party, PartyOptions } from './party.js';
import type { NPC, NPCOptions } from './npc.js';
import type { SceneInstance } from './scene-asset.js';
import type { Progress } from './progress.js';

import type { ThirdPersonController, ThirdPersonOptions } from './third-person.js';
import type { Combat, CombatOptions } from './combat.js';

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
export interface Level {
  readonly name: string;
  readonly root: Group;
  /** Once, after the next committed physics batch including tick 0. Cancelled on leave. */
  onReady(callback: () => void): () => void;
  buildSite(
    id: string,
    options: import('./building.js').BuildSiteOptions,
  ): import('./building.js').BuildSite;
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
  /** First eligible tick may trigger entry. Leaving the level retires the zone silently. */
  zone(id: string, object: Object3D, options: ZoneOptions): { readonly inside: boolean };
  /** Persistent island markets, merchant NPCs and a fleet. The level owns stepping. */
  trade(id: string, options: TradeOptions): Trade;
  /** Competing factory orders sharing a single carrier. Stepped and saved by this level. */
  logistics(id: string, options: LogisticsOptions): Logistics;
  /** Level-owned simulation with automatic fixed steps, inspection and save/load. */
  settlement(id: string, options?: SettlementOptions): Settlement;
  /** Level-owned clock with persisted time and weather. */
  clock(id: string, options?: ClockOptions & { enabled?: () => boolean }): WorldClock;
  /** Move a character to a destination as long as the leader stays close. */
  escort(id: string, object: Object3D, options: EscortOptions): Escort;
  /** Bind a squad to level actors, rally points, navigation and checkpoints. */
  party(id: string, options: PartyOptions): Party;
  /** Automatically register the campaign for saves and fixed-step skill cooldowns. */
  rpg(id: string, options: RPGOptions, clock?: { enabled?: () => boolean }): RPG;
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
  thirdPerson(body: CharacterBody, options?: ThirdPersonOptions): ThirdPersonController;
  combat(options: CombatOptions): Combat;
  character<T extends Object3D>(object: T, options?: CharacterOptions): CharacterBody<T>;
  kinematic<T extends Object3D>(object: T, options?: KinematicOptions): KinematicBody<T>;
  /** Scene nodes and their descendants release barriers when their instance is unloaded. */
  barrier(object: Object3D, options: BarrierOptions): Barrier;
  body<T extends Object3D>(object: T, options: BodyOptions): Body<T>;
  onTick(callback: (step: { tick: number; delta: number }) => void): () => void;
  /** After each fixed tick's physics and events. Cancelled on level exit or failed build. */
  afterPhysics: Game['afterPhysics'];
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
