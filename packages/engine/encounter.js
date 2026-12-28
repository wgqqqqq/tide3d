// Rust owns hit points, initiative and cooldowns. Keep the most recent readback
// for getters so inspecting one combatant never steps the world a second time.
const states = ['chasing', 'fighting', 'won', 'lost'];

export class Encounter {
  #duel;
  #view;

  constructor(
    { hp, damage, cooldown, enemyHp, enemyDamage, enemyCooldown, range, assistDamage },
    saved,
  ) {
    const row = [1, hp, damage, cooldown, enemyHp, enemyDamage, enemyCooldown, range, assistDamage];
    if (saved !== undefined) {
      if (saved?.version !== 1) throw TypeError('Expected a v1 encounter save');
      row.push(
        saved.hp,
        saved.enemyHp,
        states.indexOf(saved.status),
        saved.cooldownTicks,
        saved.enemyCooldownTicks,
        saved.assistCooldownTicks,
      );
    }
    if (!row.every(Number.isFinite)) throw TypeError('Expected finite encounter values');
    const simulation = globalThis.__tideHost?.createSimulation?.();
    try {
      if (!simulation?.createEncounter)
        throw Error('TIDE_MISSING_ENCOUNTER: rebuild the Tide3D game host');
      this.#duel = simulation.createEncounter(new Float64Array(row));
      this.#view = this.#duel.observe();
    } finally {
      simulation?.free?.();
    }
  }

  get hp() {
    return this.#view[0];
  }
  get enemyHp() {
    return this.#view[1];
  }
  get status() {
    return states[this.#view[2]];
  }

  step(distance, assist = false) {
    if (!this.#duel) throw Error('Encounter has been disposed');
    if (!Number.isFinite(distance) || distance < 0 || typeof assist !== 'boolean')
      throw TypeError('Expected finite nonnegative distance and boolean assist');
    const row = this.#duel.step(distance, assist);
    this.#view = row;
    return { hit: row[6], counter: row[7], assist: row[8] };
  }

  snapshot() {
    return {
      version: 1,
      hp: this.hp,
      enemyHp: this.enemyHp,
      status: this.status,
      cooldownTicks: this.#view[3],
      enemyCooldownTicks: this.#view[4],
      assistCooldownTicks: this.#view[5],
    };
  }

  dispose() {
    this.#duel?.free?.();
    this.#duel = null;
  }
}
