// Slot 0 is reserved for player hits and for an absent target. Rust owns the
// simulation. The SDK keeps a single readback and translates slots to stable IDs.
const roles = [null, 'damage', 'tank', 'healer'];
const states = ['active', 'won', 'lost'];

export class Squad {
  #battle;
  #view;
  #ids = ['player'];
  #rules;
  #roles = [];
  #supportSize = 0;

  constructor({ allies, enemies }) {
    if (
      ![allies, enemies].every(
        (side) => Array.isArray(side) && side.length > 0 && side.length <= 32,
      )
    )
      throw TypeError('Expected 1–32 fighters per side');
    const specialized = (side) => side.some((member) => member.role !== undefined);
    const tactical = specialized(allies) || specialized(enemies);
    this.#rules = [tactical ? 2 : 1, allies.length, enemies.length];
    for (const side of [allies, enemies]) {
      const team = specialized(side);
      for (const {
        id,
        hp,
        damage,
        cooldown,
        range,
        role = 'damage',
        heal,
        threatMultiplier,
      } of side) {
        if (typeof id !== 'string' || !id.trim() || this.#ids.includes(id))
          throw TypeError('Expected unique fighter IDs other than player');
        if (roles.indexOf(role) < 1 || (heal !== undefined && role !== 'healer'))
          throw TypeError('Expected a squad role and healing only on a healer');
        if (
          threatMultiplier !== undefined &&
          (role !== 'tank' ||
            !Number.isInteger(threatMultiplier) ||
            threatMultiplier < 0 ||
            threatMultiplier > 0xffffffff)
        )
          throw TypeError('Expected an unsigned tank threat multiplier');
        this.#ids.push(id);
        this.#rules.push(hp, damage, cooldown, range);
        if (tactical) {
          this.#roles.push(role);
          const healer = role === 'healer';
          if (healer) this.#supportSize += side.length;
          this.#rules.push(
            threatMultiplier !== undefined ? 4 : team ? roles.indexOf(role) : 0,
            threatMultiplier ?? (healer && heal === undefined ? damage : healer ? heal : 0),
          );
        }
      }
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

  step(distances, bonus = 0, healingDistances) {
    if (!this.#battle) throw Error('Squad has been disposed');
    if (
      !(Array.isArray(distances) || distances instanceof Float64Array) ||
      distances.length !== this.#rules[1] * this.#rules[2] ||
      !distances.every(Number.isFinite) ||
      !Number.isFinite(bonus)
    )
      throw TypeError('Expected finite distances for each ally-enemy pair and finite bonus');
    if (
      healingDistances !== undefined &&
      (!(Array.isArray(healingDistances) || healingDistances instanceof Float64Array) ||
        healingDistances.length !== this.#supportSize ||
        !healingDistances.every(Number.isFinite))
    )
      throw TypeError('Expected one friendly distance per healer and team member');
    const packet = new Float64Array(distances.length + (healingDistances?.length ?? 0));
    packet.set(distances);
    if (healingDistances) packet.set(healingDistances, distances.length);
    const row = this.#battle.step(packet, bonus);
    this.#view = row;
    const hits = [];
    const tactical = this.#roles.length > 0;
    for (
      let i = 1 + (tactical ? 5 : 3) * (this.#ids.length - 1);
      i < row.length;
      i += tactical ? 4 : 3
    ) {
      const hit = { from: this.#ids[row[i]], to: this.#ids[row[i + 1]], damage: row[i + 2] };
      if (tactical && row[i + 3]) hit.heal = row[i + 3];
      hits.push(hit);
    }
    return hits;
  }

  snapshot() {
    const tactical = this.#roles.length > 0;
    const members = this.#ids.slice(1).map((id, i) => {
      const start = 1 + (tactical ? 5 : 3) * i;
      return {
        id,
        hp: this.#view[start],
        target: this.#view[start + 1] ? this.#ids[this.#view[start + 1]] : null,
        cooldownTicks: this.#view[start + 2],
        ...(tactical && {
          role: this.#roles[i],
          threat: this.#view[start + 3],
          healing: this.#view[start + 4],
        }),
      };
    });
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
      // Original v1 checkpoints have no tactical fields. Upgrade in place
      // without replaying attacks or imposing a reset on the old party.
      if (
        member.role !== undefined ||
        member.threat !== undefined ||
        member.healing !== undefined
      ) {
        if (!this.#roles.length || member.role !== this.#roles[i])
          throw TypeError('Incompatible squad role in save');
        row.push(member.threat, member.healing);
      } else if (this.#roles.length) row.push(0, 0);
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
