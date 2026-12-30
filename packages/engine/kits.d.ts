import type { ComponentSnapshots } from './components.js';
export * from './components.js';
export type * from './building.js';
export type * from './combat.js';
export type * from './third-person.js';
export * from './trade.js';
export * from './delivery.js';
export * from './logistics.js';
export * from './settlement.js';
export { WorldClock } from './world.js';
export type { Escort, ClockOptions, ClockSnapshot, EscortOptions, EscortSnapshot } from './world.js';
export type * from './party.js';
export * from './squad.js';
export * from './rpg.js';
export * from './hunt.js';
export * from './network.js';
export * from './gpu-network.js';
export * from './district.js';
export * from './flow.js';
export * from './route.js';
export * from './chase.js';
export * from './traffic.js';

// Only consumers of the kits need their optional, grouped observations.
declare module './index.js' {
  interface GameSnapshot extends ComponentSnapshots {}
}
