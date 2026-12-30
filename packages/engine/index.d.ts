import type { Camera, Material, Object3D, Scene, TideRenderer, Vector3 } from '@tide3d/three';
import type { ComponentSnapshots } from './components.js';
import type { SaveSnapshot, StorageAdapter, ProgressSource } from './progress.js';
import { Actors, GameAssets } from './gameplay.js';
export type {
  LabelStyle,
  PanelTextStyle,
  PanelButtonStyle,
  PanelImage,
  PanelBounds,
  PanelPlacement,
} from './ui.js';
export type {
  GameModel,
  BoneMount,
  ModelAnimator,
  AnimationState,
  AnimatorOptions,
  AnimationMarker,
} from './models.js';
export type {
  Combat,
  CombatOptions,
  CombatEnemyOptions,
  CombatEnemy,
  CombatInput,
  CombatEvents,
} from './combat.js';
export type {
  ThirdPersonController,
  ThirdPersonOptions,
  ThirdPersonInput,
} from './third-person.js';
export type { SceneAsset, SceneNode, SceneInstance, SceneLayout } from './scene-asset.js';
import type { SceneAsset, SceneLayout } from './scene-asset.js';
export type { Level, Barrier, BarrierOptions, ComponentScope } from './levels.js';
export type { Actor, ActorOptions, Prefab } from './gameplay.js';
export type { SoundOptions, SoundLayer, AudioPoint, PlaybackOptions } from './audio.js';
export { AnimationPlayer } from './animation.js';
export { Goals } from './goals.js';
export type { SaveSnapshot, StorageAdapter, ProgressSource };
import type { Levels } from './levels.js';
import { Models } from './models.js';
import { GameAudio } from './audio.js';
import { GameUI } from './ui.js';
export { Actors, GameAssets, Models, GameAudio, GameUI };
export type { Levels };
export type * from './building.js';
export type * from './regions.js';
export { Inventory } from './inventory.js';
export type { InventorySnapshot, ResourceAmounts } from './inventory.js';
export * from './components.js';
export * from './stream.js';
export * from './effects.js';
export * from './network.js';
export * from './flow.js';
export * from './gpu-flow.js';
export * from './gpu-kernel.js';
export * from './gpu-network.js';
export * from './district.js';
export * from './route.js';
export * from './chase.js';
export * from './traffic.js';
export * from './logistics.js';
export * from './trade.js';
export * from './settlement.js';
export * from './procedural.js';
export type { GridObstacle } from './navigation.js';
export { NavGrid } from './navigation.js';

type Vec = readonly [number, number, number];
type Unsubscribe = () => void;
export type SystemName = 'levels' | 'physics' | 'models' | 'ui' | 'hud' | 'audio';
declare const system: unique symbol;
export interface GameSystem<K extends SystemName> {
  readonly key: K;
  readonly [system]: true;
}
export const levels: GameSystem<'levels'>;
export const physics: GameSystem<'physics'>;
export const models: GameSystem<'models'>;
export const ui: GameSystem<'ui'>;
export const audio: GameSystem<'audio'>;
export const hud: GameSystem<'hud'>;
export type GameOptions<K extends SystemName = never> = GameSetup<K> &
  ([K] extends [never] ? unknown : { systems: readonly GameSystem<K>[] });
interface GameSetup<K extends SystemName> {
  /** Explicit imports. Omit for a game without simulation or presentation plugins. */
  systems?: readonly GameSystem<K>[];
  scene: Scene;
  camera: Camera;
  /** Y acceleration in units/s². Defaults to -18. Set to 0 for planar motion. */
  gravity?: number;
  seed?: number;
  renderer?: TideRenderer;
  /** Opt in to left-side directional drag and right-side interaction. */
  touch?: boolean;
  /** Drag on the right to look instead of interacting. Mouse drags can start on either side. */
  look?: boolean;
  /** Add or override KeyboardEvent.code bindings. Keys may share an action. */
  keys?: Readonly<Record<string, string>>;
  /** Press a mounted GamePanel button before routing remaining fingers to movement/interact. */
  panelInput?: 'ui' extends K ? boolean : false;
  /** Defaults to a synchronous storage adapter supplied by the host, if any. */
  storage?: StorageAdapter;
  saveKey?: string;
  progress?: ProgressSource;
}

export interface ActionEvent {
  /** Omit for the next simulation tick. Tick 0 has no input. */
  tick?: number;
  action: string;
  pressed: boolean;
}
export interface GameInput {
  /** Queue an edge for the next simulation tick, including on zero-step frames. */
  set(action: string, pressed: boolean): void;
  held(action: string): boolean;
  /** True on a rising edge this tick, even after release. Reads do not consume the edge. */
  pressed(action: string): boolean;
  /** Unit XZ movement from left/right/up/down. Up is negative Z. */
  axis(): [number, number];
  /** Drag delta this simulation tick in fractions of viewport width and height, positive right/down. */
  look(): [number, number];
  drag(dx: number, dy: number): void;
  /** Fires when the last source releases the action, including cancellation and blur. */
  onRelease(
    action: string,
    callback: (event: Required<ActionEvent> & { pressed: false; cancelled: boolean }) => void,
  ): Unsubscribe;
  /** Only fires on the rising edge. */
  on(action: string, callback: (event: Required<ActionEvent>) => void): Unsubscribe;
}
export interface GameHud {
  set(key: string, value: number): void;
  snapshot(): Record<string, number>;
}
interface QueryLayer {
  /** Physical layer index 0..31. Defaults to 0, independent of spatial queries. */
  collisionLayer?: number;
  /** Both masks must include the opposite layer. Defaults to all 32 layers. */
  collisionMask?: number;
  /** Spatial query layer index 0..31, default 0. Does not change collision response. */
  queryLayer?: number;
}
interface BoxShape extends QueryLayer {
  /** World Y radians for spatial queries only. Nonzero requires explicit size.
   * Defaults to collisionYaw, or 0. Does not change physical contacts. */
  queryYaw?: number;
  collider?: 'box';
  /** Full world extents. Inferred only for centered BoxGeometry. */
  size?: Vec;
}
interface Surface {
  /** Friction coefficient in [0,1]. Defaults to 0. */
  friction?: number;
  /** Fraction of relative normal speed returned in [0,1]. Defaults to 0. */
  restitution?: number;
}
interface FixedSurface extends Surface {
  /** World Y angle in radians for both contacts and queries. Requires explicit size. */
  collisionYaw?: number;
}
export type BoxBodyOptions = BoxShape &
  (
    | ({
        type: 'dynamic';
        /** Kilograms in [1e-6,1e12]. Defaults to 1. */
        mass?: number;
      } & Surface)
    | ({ type: 'static' } & FixedSurface)
    // A runtime choice of box kind is safe with only the common shape fields.
    | {
        type: 'dynamic' | 'static' | 'sensor';
        mass?: never;
        friction?: never;
        restitution?: never;
        collisionYaw?: never;
      }
    | {
        type: 'sensor';
        /** Called once per dynamic body entering this nonblocking box. */
        onEnter?: (actor: Body) => void;
        /** A swept crossing can enter and exit in the same tick. Removal cancels events. */
        onExit?: (actor: Body) => void;
      }
  );
/** One-shot consumption is an optional interaction built on persistent sensors. */
export type PickupOptions<T extends Object3D = Object3D> = BoxShape & {
  onCollect?: (item: Body<T>, actor: Body) => void;
};
export function addPickup<T extends Object3D>(
  owner: Game<'physics'> | import('./levels.js').Level<'physics'>, object: T, options?: PickupOptions<T>
): Body<T>;
export interface RampBodyOptions extends QueryLayer {
  type: 'static';
  collider: 'ramp';
  /** Full world dimensions of the bounding box. Its center is the object origin. */
  size: Vec;
  /** World axis pointing from the low edge to the high edge. */
  uphill: '+x' | '-x' | '+z' | '-z';
}
export interface CharacterOptions extends QueryLayer {
  /** Vertical capsule centered on the object, full height including both caps. */
  height?: number;
  radius?: number;
  /** World units per second at full input. */
  speed?: number;
  jumpHeight?: number;
}
export interface CharacterBody<T extends Object3D = Object3D> extends Body<T> {
  readonly type: 'character';
  readonly grounded: boolean;
  /** The supporting collider at the end of the last step, if any. */
  readonly support: Body | null;
  walk(axis: readonly [number, number], multiplier?: number): void;
  jump(): boolean;
}
export interface KinematicBody<T extends Object3D = Object3D> extends Body<T> {
  readonly type: 'kinematic';
  moveTo(x: number, y: number, z: number): void;
}
export type KinematicOptions = BoxShape & FixedSurface;
export type BodyOptions =
  | BoxBodyOptions
  | RampBodyOptions
  | (CharacterOptions & { type: 'character' })
  | (KinematicOptions & { type: 'kinematic' });
export interface Body<T extends Object3D = Object3D> {
  readonly id: number;
  readonly object: T;
  readonly type: BodyOptions['type'];
  readonly worldPosition: Vec;
  readonly velocity: Vec;
  /** Set horizontal velocity, retaining vertical velocity. */
  move(x: number, z: number): void;
  /** Add world-space linear momentum. Delta velocity is impulse / mass. */
  applyImpulse(x: number, y: number, z: number): void;
  /** Move in world coordinates, clearing velocity. */
  teleport(x: number, y: number, z: number): void;
  destroy(): void;
}
export interface PhysicsRayHit {
  readonly body: Body;
  readonly distance: number;
  readonly point: Vector3;
  /** Outward unit normal. Zero for a ray starting strictly inside a shape. */
  readonly normal: Vector3;
}
export interface PhysicsQueryOptions {
  /** Visible query layers as a 32-bit bitmask. Defaults to all layers. */
  mask?: number;
  /** Ignore a live body, for example the shooter. */
  exclude?: Body;
  /** Include sensors. Defaults to false. */
  includeSensors?: boolean;
}
export interface PhysicsRayOptions extends PhysicsQueryOptions {
  /** Inclusive range in world units. Defaults to 1e12. */
  maxDistance?: number;
}
export interface GamePhysics {
  /** Most recent completed Rust step. -1 until the initial submission. */
  readonly tick: number;
  readonly size: number;
  get<T extends Object3D>(object: T): Body<T> | undefined;
  get(id: number): Body | undefined;
  readonly bridge: Readonly<GameSnapshot['bridge']>;
  character<T extends Object3D>(object: T, options?: CharacterOptions): CharacterBody<T>;
  kinematic<T extends Object3D>(object: T, options?: KinematicOptions): KinematicBody<T>;
  attach<T extends Object3D>(object: T, options: BodyOptions): Body<T>;
  /** Bodies touching or intersecting a positive-radius sphere on the last
   * completed step. Sorted by handle, empty before start. */
  overlapSphere(center: Vec | Vector3, radius: number, options?: PhysicsQueryOptions): Body[];
  /** Nearest hit on the last completed step. Does not consume pending commands. */
  raycast(
    origin: Vec | Vector3,
    direction: Vec | Vector3,
    options?: PhysicsRayOptions,
  ): PhysicsRayHit | null;
  /** Sweep a positive-radius sphere in world space. Distance is center travel.
   * Point is on the struck body, or the starting center for an initial overlap. */
  sweepSphere(
    origin: Vec | Vector3,
    radius: number,
    direction: Vec | Vector3,
    options?: PhysicsRayOptions,
  ): PhysicsRayHit | null;
}
export interface GameEvent {
  readonly tick: number;
  readonly type: 'collision' | 'sensorEnter' | 'sensorExit';
  readonly a: number;
  readonly b: number;
}
export interface GameDiagnostic {
  readonly code: string;
  readonly tick: number;
  readonly severity: 'error';
  readonly objectId: number;
  readonly materialId?: number;
  readonly evidence: Record<string, unknown>;
  readonly suggestion: string;
}
export interface GameSnapshot extends ComponentSnapshots {
  tick: number;
  seed: number;
  scene: Array<{
    id: number;
    parent: number | null;
    gameIds?: string[];
    tags?: string[];
    name: string;
    type: string;
    visible: boolean;
    effectiveVisible: boolean;
    position: Vec;
    worldPosition: Vec;
    body?: { type: Body['type']; slot: number; generation: number; velocity: Vec };
    material?: number | number[];
  }>;
  materials: Array<{
    id: number;
    name: string;
    type: string;
    color?: number;
    opacity: number;
    roughness?: number;
    metalness?: number;
  }>;
  events: GameEvent[];
  diagnostics: GameDiagnostic[];
  hud: Record<string, number>;
  ui: Record<string, string>;
  level?: string;
  zones?: Record<string, boolean>;
  components?: Record<string, unknown>;
  /** Last detail selection. Headless runs may never have rendered. */
  detail?: import('./detail.js').DetailSnapshot;
  progress?: unknown;
  /** Query-only deltas since the preceding worldPosition(s) or snapshot call. */
  sceneSync: {
    visited: number;
    upserts: number;
    removals: number;
    calls: number;
    sentBytes: number;
    receivedBytes: number;
    bytes: number;
    changes: { added: number[]; updated: number[]; removed: number[] };
  };
  bridge: { calls: number; bytes: number };
}
export const Game: {
  new <K extends SystemName = never>(options: GameOptions<K>): Game<K>;
};
/** Inferred from the selected systems. Shared helpers may declare the subset they need. */
export type Game<K extends SystemName = never> = GameCore & Pick<
  GameServices<K>,
  K | ('levels' extends K ? 'assets' | 'actors' | 'find' | 'query' : never) |
    ('models' extends K ? 'loadScene' : never)
>;

interface GameServices<K extends SystemName> {
  readonly physics: GamePhysics;
  readonly hud: GameHud;
  readonly assets: GameAssets;
  readonly actors: Actors;
  readonly levels: Levels<K>;
  readonly models: Models;
  readonly audio: GameAudio;
  readonly ui: GameUI;
  /** Preload a validated level layout and its static GLB templates. */
  loadScene(
    layout: SceneLayout | { version: number; nodes: readonly { id: string }[] },
    files?: Readonly<Record<string, Uint8Array | ArrayBuffer>>,
  ): Promise<SceneAsset>;
  /** Look up a stable ID registered in the active level. */
  find(id: string | number): Object3D | undefined;
  /** A fresh array of objects in tag registration order in the active level. */
  query(tag: string): Object3D[];
}

interface GameCore {
  readonly scene: Scene;
  readonly camera: Camera;
  readonly renderer?: TideRenderer;
  postProcess?:
    | import('./effects.js').ColorGrade
    | import('./effects.js').Bloom
    | import('./effects.js').PlanarReflection;
  readonly tick: number;
  readonly seed: number;
  readonly events: readonly GameEvent[];
  readonly diagnostics: readonly GameDiagnostic[];
  readonly input: GameInput;
  readonly progress?: ProgressSource;
  /** Synchronous. Cannot nest checkpoint operations or save during a level transition. */
  save<T = null>(data?: T): SaveSnapshot<T>;
  /** Select a checkpoint before entering a level. Throws during levels.go() or levels.clear(). */
  load<T = unknown>(snapshot?: SaveSnapshot<T>): T | undefined;
  /** Restore the slot. A missing slot or null data yields a deep copy of initial.
   * Throws during levels.go() or levels.clear(). */
  loadOr<T>(initial: T): T;
  /** Overwrite the slot with initial progress and no level snapshots. Returns a deep copy
   * of initial without resetting the tick or rebuilding the current level.
   * Throws before writing if called during levels.go() or levels.clear(). */
  restart<T>(initial: T): T;
  /** Stable for this game and object identity. Never persisted as a level alias. */
  id(value: Object3D | Material): number;
  worldPosition(object: Object3D, target?: Vector3): Vector3;
  worldPositions(objects: readonly Object3D[]): Vector3[];
  /** After input, before physics. Read the previous pose and submit this tick's motion. */
  onTick(callback: (step: { tick: number; delta: number }) => void): Unsubscribe;
  /** Once per fixed tick after physics events and automatic animation sampling, starting at tick 1.
   * Read the resolved pose for interactions and saves. Motion commands apply next tick. */
  afterPhysics(callback: (step: { tick: number; delta: number }) => void): Unsubscribe;
  /** After all automatic cameras. Use to observe the final fixed-step pose. */
  afterStep(callback: (step: { tick: number; delta: number }) => void): Unsubscribe;
  start(): this;
  stop(): void;
  /** Terminal, idempotent teardown. Supplied scenes, cameras and renderers are borrowed. */
  dispose(): void;
  step(events?: readonly ActionEvent[]): void;
  /** Queue input and run 0–6 simulation ticks without presentation.
   * In fixed-step callbacks, only advance(0, events) is allowed. It queues input for future ticks. */
  advance(seconds: number, events?: readonly ActionEvent[]): number;
  snapshot(): GameSnapshot;
  render(renderer?: Pick<TideRenderer, 'render'>, options?: { diagnostic?: boolean }): void;
}

export { GamePanel } from './ui.js';
export { GameSession } from './session.js';
export type { SessionPhase } from './session.js';

export { GridNavigator } from './navigator.js';

export * from './npc.js';
export * from './hunt.js';

export { DetailLevels } from './detail.js';
export type { DetailOptions, DetailSnapshot } from './detail.js';

export { Squad } from './squad.js';
export type {
  SquadOptions,
  SquadMember,
  SquadMemberState,
  SquadStatus,
  SquadSnapshot,
  SquadHit,
} from './squad.js';

export type { ZoneOptions } from './levels.js';
export type { Party, PartyOptions, PartyMember, PartySnapshot } from './party.js';

export { RPG } from './rpg.js';
export type {
  RPGItem,
  RPGSkill,
  RPGQuest,
  RPGReward,
  RPGChoice,
  RPGOptions,
  RPGSnapshot,
} from './rpg.js';

export { StaticScatter } from './scatter.js';
export type { ScatterOptions, ScatterSnapshot } from './scatter.js';

export { WorldClock } from './world.js';
export { Atmosphere } from './atmosphere.js';
export type { Escort, ClockOptions, ClockSnapshot, EscortOptions, EscortSnapshot } from './world.js';
export type { AtmosphereOptions, AtmosphereSnapshot } from './atmosphere.js';

export { streamCells } from './regions.js';
