/** One merchant per site. Quantities, credits and 60 Hz durations are integers. */
export interface TradeSiteOptions {
  id: string;
  stock?: number;
  target?: number;
  produce?: number;
  consume?: number;
  period?: number;
  cash?: number;
  /** Suspend production when stock + inbound reaches this amount. */
  limit?: number;
}
export interface TradeOptions {
  sites: readonly TradeSiteOptions[];
  /** Starting site ID of each carrier, in dispatch order. */
  carriers: readonly string[];
  /** Reference price. Default 6. */
  price?: number;
  capacity?: number;
  travel?: number;
  freight?: number;
  credits?: number;
}
export type TradeSiteStats = Readonly<{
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
export type TradeCarrierStats = Readonly<{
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
  sites: readonly TradeSiteStats[];
  carriers: readonly TradeCarrierStats[];
}>;
export type TradeSave = Readonly<{
  version: 2;
  data: string;
  closure: number;
  priority: number;
}>;

export class Trade {
  constructor(options: TradeOptions, saved?: TradeSave);
  readonly stats: TradeStats;
  /** Only affects future departures. Null returns to highest-margin dispatch. */
  prioritize(id: string | null): void;
  /** Delay new departures. Committed shipments continue to their destinations. */
  closeFor(ticks: number): void;
  /** Call only when not using addTrade(), which steps and saves automatically. */
  step(): TradeStats;
  reset(): void;
  snapshot(): TradeSave;
  restore(saved: TradeSave): void;
  dispose(): void;
}
