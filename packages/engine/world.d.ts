import type { Object3D } from '@tide3d/three';
import type { NavGrid } from './navigation.js';

export interface ClockOptions {
  hour?: number;
  /** Simulation seconds per full day. Default 240. */
  daySeconds?: number;
  /** Baseline weather, also restored when a timed event expires. */
  weather?: string;
}
export interface ClockSnapshot {
  version: 1;
  ticks: number;
  period: number;
  day: number;
  hour: number;
  weather: string;
  remaining: number;
}
export class WorldClock {
  constructor(options?: ClockOptions);
  readonly hour: number;
  readonly day: number;
  readonly weather: string;
  /** Zero or omitted duration keeps this weather until explicitly changed. */
  setWeather(name: string, seconds?: number): void;
  /** Move forward to the next occurrence. Does nothing at the requested hour. */
  advanceTo(hour: number): void;
  /** One fixed 60 Hz step. Auto-called by addClock(level, id, options). */
  step(): void;
  snapshot(): ClockSnapshot;
  restore(state: ClockSnapshot): void;
}
export interface EscortOptions {
  grid: NavGrid;
  leader: Object3D;
  /** Local XZ, rounded to the nearest cell. */
  destination: readonly [number, number];
  origin?: readonly [number, number];
  speed?: number;
  cellSize?: number;
  /** Maximum local XZ distance from the leader. */
  radius?: number;
  enabled?: () => boolean;
  onArrive?: () => void;
}
export interface EscortSnapshot {
  version: 1;
  status: 'idle' | 'moving' | 'waiting' | 'blocked' | 'arrived';
  position: [number, number];
}
export class Escort {
  private constructor();
  readonly status: EscortSnapshot['status'];
  /** Starts once, within the leader's radius. */
  start(): boolean;
  snapshot(): EscortSnapshot;
}
