// JS selects a target and reads the last completed tick. Rust checks reach,
// advances the timers and resolves both sides in one call.
function stats({ hp, shield = 0, range, damage, cooldownTicks }) {
  return [hp, shield, range, damage, cooldownTicks];
}

export class Combat {
  #battle;
  #view;
  #enemies;
  #distances;
  #range;
  #target = -1;

  constructor(options) {
    const {
      enemies,
      invulnerabilityTicks = 30,
      dodgeTicks = 12,
      dodgeCooldownTicks = 45,
    } = options;
    if (!Array.isArray(enemies) || enemies.length < 1 || enemies.length > 32)
      throw TypeError('Expected between 1 and 32 combat enemies');
    const row = [1, ...stats(options), invulnerabilityTicks, dodgeTicks, dodgeCooldownTicks];
    for (const enemy of enemies) row.push(...stats(enemy), enemy.windupTicks);
    if (!row.every(Number.isFinite)) throw TypeError('Expected finite combat stats');
    this.#range = row[3];
    this.#distances = new Float64Array(enemies.length);

    const simulation = globalThis.__tideHost?.createSimulation?.();
    try {
      if (!simulation?.createCombat)
        throw Error('TIDE_MISSING_COMBAT: rebuild the Tide3D game host');
      this.#battle = simulation.createCombat(new Float64Array(row));
      this.#view = this.#battle.observe();
    } finally {
      simulation?.free?.();
    }

    // Keep the same references across steps, including slots of defeated enemies.
    const combat = this;
    this.#enemies = Object.freeze(
      enemies.map((_, i) => {
        const offset = 15 + i * 5;
        const windup = row[9 + i * 6 + 5];
        return Object.freeze({
          get hp() {
            return combat.#view[offset];
          },
          get shield() {
            return combat.#view[offset + 1];
          },
          get cooldownTicks() {
            return combat.#view[offset + 2];
          },
          get windupTicks() {
            return combat.#view[offset + 3];
          },
          get charge() {
            return this.windupTicks ? (windup - this.windupTicks + 1) / windup : 0;
          },
          get attacked() {
            return !!combat.#view[offset + 4];
          },
        });
      }),
    );
  }

  get tick() {
    return this.#view[0];
  }
  get hp() {
    return this.#view[1];
  }
  get shield() {
    return this.#view[2];
  }
  get kills() {
    return this.#view[3];
  }
  get cooldownTicks() {
    return this.#view[4];
  }
  get invulnerabilityTicks() {
    return this.#view[5];
  }
  get dodgeTicks() {
    return this.#view[6];
  }
  get dodgeCooldownTicks() {
    return this.#view[7];
  }
  get target() {
    return this.#target;
  }
  get enemies() {
    return this.#enemies;
  }

  step(distances, { attack = false, dodge = false, target } = {}) {
    if (!this.#battle) throw Error('Combat has been disposed');
    if (typeof attack !== 'boolean' || typeof dodge !== 'boolean')
      throw TypeError('Combat attack and dodge must be booleans');
    if (
      target !== undefined &&
      (!Number.isInteger(target) || target < -1 || target >= this.#enemies.length)
    )
      throw TypeError('Invalid combat target');
    if (distances?.length !== this.#enemies.length)
      throw TypeError('Expected one distance per combat enemy');
    let lock = -1;
    for (let i = 0; i < this.#enemies.length; i++) {
      const d = distances[i];
      if (typeof d !== 'number' || !(d >= 0))
        throw TypeError('Expected a nonnegative combat distance for enemy ' + i);
      this.#distances[i] = d;
      if (target !== undefined && target !== i) continue;
      if (this.#enemies[i].hp && d <= this.#range && (lock < 0 || d < this.#distances[lock]))
        lock = i;
    }
    const row = this.#battle.step(this.#distances, lock + 1, attack, dodge);
    this.#view = row;
    this.#target = this.hp && this.#enemies[lock]?.hp ? lock : -1;
    return {
      fired: !!row[8],
      hit: row[9] - 1,
      killed: row[10] - 1,
      hurt: row[11],
      dodged: !!row[12],
      evaded: !!row[13],
      died: !!row[14],
    };
  }

  dispose() {
    this.#battle?.free?.();
    this.#battle = null;
  }
}
