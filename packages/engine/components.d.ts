import type { Level } from './levels.js';
import type { CharacterBody } from './index.js';
import type { Object3D } from '@tide3d/three';
import type { BuildSite, BuildSiteOptions } from './building.js';
import type { Trade, TradeOptions } from './trade.js';
import type { Logistics, LogisticsOptions } from './logistics.js';
import type { Settlement, SettlementOptions } from './settlement.js';
import type { ClockOptions, WorldClock, Escort, EscortOptions } from './world.js';
import type { RPG, RPGOptions } from './rpg.js';
import type { Party, PartyOptions } from './party.js';
import type { ThirdPersonController, ThirdPersonOptions } from './third-person.js';
import type { Combat, CombatOptions } from './combat.js';

/** Register with one level. The level owns updates, inspection and teardown. */
export function addBuildSite(level: Level<'physics'>, id: string, options: BuildSiteOptions): BuildSite;
/** Non-solid pieces never create colliders. */
export function addBuildSite(
  level: Level,
  id: string,
  options: BuildSiteOptions & { pieces: Readonly<Record<string, { solid: false }>> },
): BuildSite;
export function addTrade(level: Level, id: string, options: TradeOptions): Trade;
export function addLogistics(level: Level, id: string, options: LogisticsOptions): Logistics;
export function addSettlement(level: Level, id: string, options?: SettlementOptions): Settlement;
export function addClock(
  level: Level,
  id: string,
  options?: ClockOptions & { enabled?: () => boolean },
): WorldClock;
export function addEscort(
  level: Level,
  id: string,
  object: Object3D,
  options: EscortOptions,
): Escort;
export function addParty(level: Level, id: string, options: PartyOptions): Party;
export function addRPG(
  level: Level,
  id: string,
  options: RPGOptions,
  clock?: { enabled?: () => boolean },
): RPG;
export function addThirdPerson(
  level: Level<'physics'>,
  body: CharacterBody,
  options?: ThirdPersonOptions,
): ThirdPersonController;
export function addCombat(level: Level, options: CombatOptions): Combat;

/** Present only for components registered on the current level. */
export interface ComponentSnapshots {
  trade?: Record<string, import('./trade.js').TradeStats>;
  logistics?: Record<string, import('./logistics.js').LogisticsStats>;
  settlements?: Record<string, import('./settlement.js').SettlementStats>;
  clocks?: Record<string, import('./world.js').ClockSnapshot>;
  escorts?: Record<string, import('./world.js').EscortSnapshot>;
  parties?: Record<string, import('./party.js').PartySnapshot>;
  campaigns?: Record<string, import('./rpg.js').RPGSnapshot>;
}
