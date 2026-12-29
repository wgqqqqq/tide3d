export type ResourceAmounts = Readonly<Record<string, number>>;

export interface InventorySnapshot {
  version: 1;
  amounts: Record<string, number>;
  lastTransfer: number;
}

/** Named, nonnegative safe integer balances. Unknown resources start at zero. */
export class Inventory {
  constructor(initial?: ResourceAmounts);
  count(id: string): number;
  has(cost: ResourceAmounts): boolean;
  /** Validate all balances before an optional synchronous effect. Throw to abort the grant. */
  grant(amounts: ResourceAmounts, effect?: () => void): void;
  /** A shortage returns false without running the effect. Throwing aborts the debit. */
  spend(cost: ResourceAmounts, effect?: () => void): boolean;
  /** All or nothing. Optional increasing sequence numbers deduplicate transfers from this inventory. */
  transferTo(target: Inventory, amounts: ResourceAmounts, sequence?: number): boolean;
  snapshot(): InventorySnapshot;
  restore(saved: InventorySnapshot): void;
}
