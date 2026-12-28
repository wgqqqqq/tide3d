import type { Camera, Object3D, Scene, TideRenderer } from '@tide3d/three';

type Vec = readonly [number, number, number];
type Unsubscribe = () => void;
export interface GameOptions {
  scene: Scene;
  camera: Camera;
  /** Y acceleration in units/s². Defaults to -18. Set to 0 for planar motion. */
  gravity?: number;
  seed?: number;
  renderer?: TideRenderer;
}

export interface ActionEvent {
  /** Omit for the next simulation tick. Tick 0 has no input. */
  tick?: number;
  action: string;
  pressed: boolean;
}
export interface GameInput {
  held(action: string): boolean;
  /** Only fires on the rising edge. */
  on(action: string, callback: (event: Required<ActionEvent>) => void): Unsubscribe;
}
export interface GameHud {
  set(key: string, value: number): void;
  snapshot(): Record<string, number>;
}
export interface BoxBodyOptions {
  type: 'dynamic' | 'static' | 'sensor';
  collider?: 'box';
  /** Full world extents. Inferred only for centered BoxGeometry. */
  size?: Vec;
}
export interface Body<T extends Object3D = Object3D> {
  readonly id: number;
  readonly object: T;
  readonly type: BoxBodyOptions['type'];
  readonly worldPosition: Vec;
  readonly velocity: Vec;
  /** Set horizontal velocity, retaining vertical velocity. */
  move(x: number, z: number): void;
  applyImpulse(x: number, y: number, z: number): void;
  /** Move in world coordinates, clearing velocity. */
  teleport(x: number, y: number, z: number): void;
  destroy(): void;
}
export interface GamePhysics {
  readonly bridge: Readonly<GameSnapshot['bridge']>;
  attach<T extends Object3D>(object: T, options: BoxBodyOptions): Body<T>;
}
export interface GameEvent {
  readonly tick: number;
  readonly type: 'pickup' | 'collision';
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
export interface GameSnapshot {
  tick: number;
  seed: number;
  scene: Array<{
    id: number;
    parent: number | null;
    name: string;
    type: string;
    visible: boolean;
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
  bridge: { calls: number; bytes: number };
}
export class Game {
  constructor(options: GameOptions);
  readonly scene: Scene;
  readonly camera: Camera;
  readonly renderer?: TideRenderer;
  readonly tick: number;
  readonly seed: number;
  readonly events: readonly GameEvent[];
  readonly diagnostics: readonly GameDiagnostic[];
  readonly input: GameInput;
  readonly physics: GamePhysics;
  readonly hud: GameHud;
  onTick(callback: (step: { tick: number; delta: number }) => void): Unsubscribe;
  /** The sensor is hidden and consumed before the callback. */
  onPickup(callback: (sensor: Body, actor: Body) => void): Unsubscribe;
  start(): this;
  stop(): void;
  step(events?: readonly ActionEvent[]): void;
  /** Queue input and run 0–6 simulation ticks without presentation. */
  advance(seconds: number, events?: readonly ActionEvent[]): number;
  snapshot(): GameSnapshot;
  render(renderer?: Pick<TideRenderer, 'render'>, options?: { diagnostic?: boolean }): void;
}
