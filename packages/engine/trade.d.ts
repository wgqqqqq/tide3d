/** One merchant per island. Quantities, credits and 60 Hz durations are integers. */
export interface TradeIslandOptions {
  id: string;
  stock?: number;
  target?: number;
  produce?: number;
  consume?: number;
  period?: number;
  cash?: number;
}
export interface TradeOptions {
  islands: readonly TradeIslandOptions[];
  ships?: number;
  capacity?: number;
  travel?: number;
  freight?: number;
  credits?: number;
}
export type TradeIslandStats = Readonly<{
  id: string;
  stock: number;
  target: number;
  price: number;
  incoming: number;
  delivered: number;
  consumed: number;
  produced: number;
  /** Cumulative unmet demand, in units. */
  shortage: number;
  orders: number;
  cash: number;
  decision: 'buy' | 'sell' | 'hold';
  sold: number;
  /** Cash ring-fenced for accepted orders, included in cash. */
  reserved: number;
  volume: number;
}>;
export type TradeShipStats = Readonly<{
  id: number;
  from: string;
  to: string;
  quantity: number;
  elapsed: number;
  duration: number;
  active: boolean;
  trips: number;
  spent: number;
  earned: number;
  /** Cash flow, including the current cargo purchase. */
  profit: number;
  /** Guaranteed sale price per unit of cargo. Zero when empty. */
  price: number;
}>;
export type TradeStats = Readonly<{
  tick: number;
  credits: number;
  profit: number;
  spent: number;
  earned: number;
  decisions: number;
  delivered: number;
  blocked: boolean;
  remaining: number;
  priority: string | null;
  islands: readonly TradeIslandStats[];
  ships: readonly TradeShipStats[];
}>;
export type TradeSave = Readonly<{
  version: 1;
  data: string;
  closure: number;
  priority: number;
}>;

export class Trade {
  constructor(options: TradeOptions, saved?: TradeSave);
  readonly stats: TradeStats;
  /** Only affects future departures. Null returns to highest-margin dispatch. */
  prioritize(id: string | null): void;
  /** Delay new departures. Ships on the water continue to their destinations. */
  closeFor(ticks: number): void;
  /** Call only when not using level.trade(), which steps and saves automatically. */
  step(): TradeStats;
  reset(): void;
  snapshot(): TradeSave;
  restore(saved: TradeSave): void;
  dispose(): void;
}
