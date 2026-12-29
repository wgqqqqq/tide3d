/** Declare the same goals before loading a save. The game owns their targets. */
export class Goals {
  /** A positive integer target defaults to one. */
  add(id: string, options?: { target?: number }): this;
  /** Add a non-negative integer and return the new count, capped at the target. */
  advance(id: string, amount?: number): number;
  get(id: string): number;
  complete(id: string): boolean;
  initial(): Record<string, number>;
  snapshot(): Record<string, number>;
  restore(values: unknown): void;
}
