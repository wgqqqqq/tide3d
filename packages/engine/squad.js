// Slot 0 is reserved for player hits and for an absent target. Rust owns the
// simulation. The SDK keeps a single readback and translates slots to stable IDs.
const states = ['active', 'won', 'lost'];

export class Squad {
  #battle;
  #view;
  #ids = ['player'];
  #rules;

  constructor({ allies, enemies }) {
    if (
      ![allies, enemies].every(
        (side) => Array.isArray(side) && side.length > 0 && side.length <= 32,
      )
    )
      throw TypeError('Expected 1–32 fighters per side');
    this.#rules = [1, allies.length, enemies.length];
    for (const { id, hp, damage, cooldown, range } of [...allies, ...enemies]) {
      if (typeof id !== 'string' || !id.trim() || this.#ids.includes(id))
        throw TypeError('Expected unique fighter IDs other than player');
      this.#ids.push(id);
      this.#rules.push(hp, damage, cooldown, range);
    }
    this.#open(this.#rules);
  }

  #open(row) {
    if (!row.every(Number.isFinite)) throw TypeError('Expected finite squad values');
    const simulation = globalThis.__tideHost?.createSimulation?.();
    try {
      if (!simulation?.createSquad) throw Error('TIDE_MISSING_SQUAD: rebuild the Tide3D game host');
      const next = simulation.createSquad(new Float64Array(row));
      const view = next.observe();
      this.#battle?.free?.();
      this.#battle = next;
      this.#view = view;
    } finally {
      simulation?.free?.();
    }
  }

  get status() {
    return states[this.#view[0]];
  }

  step(distances, bonus = 0) {
    if (!this.#battle) throw Error('Squad has been disposed');
    if (
      !(Array.isArray(distances) || distances instanceof Float64Array) ||
      distances.length !== this.#rules[1] * this.#rules[2] ||
      !distances.every(Number.isFinite) ||
      !Number.isFinite(bonus)
    )
      throw TypeError('Expected finite distances for each ally-enemy pair and finite bonus');
    const row = this.#battle.step(Float64Array.from(distances), bonus);
    this.#view = row;
    const hits = [];
    for (let i = 1 + 3 * (this.#ids.length - 1); i < row.length; i += 3) {
      hits.push({ from: this.#ids[row[i]], to: this.#ids[row[i + 1]], damage: row[i + 2] });
    }
    return hits;
  }

  snapshot() {
    const members = this.#ids.slice(1).map((id, i) => ({
      id,
      hp: this.#view[1 + 3 * i],
      target: this.#view[2 + 3 * i] ? this.#ids[this.#view[2 + 3 * i]] : null,
      cooldownTicks: this.#view[3 + 3 * i],
    }));
    return {
      version: 1,
      status: this.status,
      allies: members.slice(0, this.#rules[1]),
      enemies: members.slice(this.#rules[1]),
    };
  }

  restore(saved) {
    if (!this.#battle) throw Error('Squad has been disposed');
    if (
      saved?.version !== 1 ||
      !Array.isArray(saved.allies) ||
      !Array.isArray(saved.enemies) ||
      saved.allies.length !== this.#rules[1] ||
      saved.enemies.length !== this.#rules[2]
    )
      throw TypeError('Expected a matching v1 squad save');
    const row = [...this.#rules, states.indexOf(saved.status)];
    for (const [i, member] of [...saved.allies, ...saved.enemies].entries()) {
      const { id, hp, target, cooldownTicks } = member;
      const slot = target === null ? 0 : this.#ids.indexOf(target);
      if (id !== this.#ids[i + 1] || slot < 0 || target === 'player')
        throw TypeError('Invalid squad ID in save');
      row.push(hp, slot, cooldownTicks);
    }
    this.#open(row);
  }

  reset() {
    if (!this.#battle) throw Error('Squad has been disposed');
    this.#open(this.#rules);
  }

  dispose() {
    this.#battle?.free?.();
    this.#battle = null;
  }
}
