import { GridNavigator, clear } from './navigator.js';
import { Squad } from './squad.js';

// Authoring layer for an allied group against stationary defenders. The level
// owns actors and checkpoint lifetime. Rust owns A*, targets and combat state.
export class Party {
  #members;
  #allies;
  #enemies;
  #battle;
  #rules;
  #distances;
  #healers = [];
  #friendly;
  #bonus = 0;
  #active = true;

  constructor(level, id, options) {
    const { grid, origin = [0, 0], cellSize = 1, allies, enemies } = options;
    this.#rules = {
      origin,
      cellSize,
      enabled: () => true,
      deploy: () => true,
      engage: () => true,
      ...options,
    };
    for (const k of ['deploy', 'engage', 'enabled'])
      if (typeof this.#rules[k] !== 'function') throw TypeError('Invalid party callback ' + k);
    this.#battle = level.own(new Squad({ allies, enemies }));
    this.#distances = new Float64Array(allies.length * enemies.length);
    const models = new Set();
    const bind = (member, side) => {
      const { object, id, speed = 4, rally } = member;
      if (
        !object?.isObject3D ||
        models.has(object) ||
        (object.parent && object.parent !== level.root)
      )
        throw TypeError('Expected a distinct actor in level space for ' + id);
      models.add(object);
      const nav = new GridNavigator(object, grid, { origin, cellSize, speed });
      const pos = object.position;
      const start = [pos.x, pos.z];
      if (rally && (rally.length !== 2 || !rally.every(Number.isFinite)))
        throw TypeError('Invalid rally point for ' + id);
      // Validate coordinates with the same mapping used for movement.
      nav.moveTo(...(rally ?? start)).stop();
      level.actor(level.register(id, object, ['party', side]));
      return { ...member, object, nav, pos, start, goal: null };
    };
    this.#allies = allies.map((a) => bind(a, 'ally'));
    this.#enemies = enemies.map((e) => bind(e, 'enemy'));
    this.#members = [...this.#allies, ...this.#enemies];
    let friendlyCount = 0;
    for (const side of [this.#allies, this.#enemies]) {
      for (const member of side)
        if (member.role === 'healer') {
          this.#healers.push({ member, side });
          friendlyCount += side.length;
        }
    }
    if (friendlyCount) this.#friendly = new Float64Array(friendlyCount);
    level.onLeave(() => {
      this.#active = false;
    });
    level.persist('party:' + id, {
      save: () => this.snapshot(),
      restore: (state) => {
        try {
          this.#battle.restore(state);
          if (!Number.isInteger(state.bonus) || state.bonus < 0 || state.bonus > 0xffffffff)
            throw TypeError('Invalid queued assist');
          this.#bonus = state.bonus;
          for (const m of this.#members) {
            const p = state.positions[m.id];
            if (!Array.isArray(p) || p.length !== 2) throw TypeError('Invalid position');
            m.nav.moveTo(...p).stop();
            [m.pos.x, m.pos.z] = p;
          }
        } catch (cause) {
          throw Object.assign(new Error('Cannot restore party ' + id, { cause }), {
            code: 'TIDE_PARTY_SAVE',
          });
        }
      },
    });
    this.#display(this.#battle.snapshot());
    level.onTick(({ delta }) => this.#step(delta));
  }
  get status() {
    return this.#battle.status;
  }
  snapshot() {
    return {
      ...this.#battle.snapshot(),
      bonus: this.#bonus,
      positions: Object.fromEntries(this.#members.map((m) => [m.id, [m.pos.x, m.pos.z]])),
    };
  }
  #display(state) {
    const show = this.#rules.deploy();
    for (const [i, unit] of [...state.allies, ...state.enemies].entries())
      this.#members[i].object.visible = show && unit.hp > 0;
  }
  #walk(m, goal, delta) {
    if (!goal) return;
    if (!m.goal || goal[0] !== m.goal[0] || goal[1] !== m.goal[1]) {
      m.nav.moveTo(...goal);
      m.goal = goal;
    }
    const { x, z } = m.pos;
    m.nav.update(delta);
    if (x !== m.pos.x || z !== m.pos.z) m.object.rotation.y = Math.atan2(m.pos.x - x, m.pos.z - z);
  }
  #distance(a, e) {
    const d = Math.hypot(a.pos.x - e.pos.x, a.pos.z - e.pos.z);
    if (d > Math.max(a.range, e.range)) return d;
    const { grid, origin, cellSize } = this.#rules;
    const cell = ({ pos }) => [
      Math.round((pos.x - origin[0]) / cellSize),
      Math.round((pos.z - origin[1]) / cellSize),
    ];
    return clear(grid, cell(a), cell(e)) ? d : Number.MAX_VALUE;
  }
  get canAssist() {
    if (
      !this.#active ||
      this.#bonus ||
      this.status !== 'active' ||
      !this.#rules.enabled() ||
      !this.#rules.deploy() ||
      !this.#rules.engage()
    )
      return false;
    const state = this.#battle.snapshot();
    return this.#allies.some(
      (a, i) =>
        state.allies[i].hp > 0 &&
        this.#enemies.some((e, j) => state.enemies[j].hp > 0 && this.#distance(a, e) <= a.range),
    );
  }
  assist(power) {
    if (!Number.isInteger(power) || power <= 0 || power > 0xffffffff || !this.canAssist)
      return false;
    this.#bonus = power;
    return true;
  }
  retry() {
    if (!this.#active || this.status !== 'lost') return false;
    this.#battle.reset();
    for (const m of this.#members) {
      m.nav.stop();
      m.goal = null;
      [m.pos.x, m.pos.z] = m.start;
    }
    this.#display(this.#battle.snapshot());
    return true;
  }
  #step(delta) {
    if (!this.#active || !this.#rules.enabled()) return;
    if (!this.#rules.deploy()) {
      for (const m of this.#members) m.object.visible = false;
      return;
    }
    if (this.status !== 'active') {
      this.#display(this.#battle.snapshot());
      return;
    }
    if (!this.#rules.engage()) {
      const state = this.#battle.snapshot();
      this.#display(state);
      for (const [i, m] of this.#allies.entries())
        if (state.allies[i].hp) this.#walk(m, m.rally, delta);
      return;
    }
    let i = 0;
    for (const a of this.#allies)
      for (const e of this.#enemies) this.#distances[i++] = this.#distance(a, e);
    // Append only healer rows. The same world-space ranges and line-of-sight
    // tests govern both attacks and support, including when the grid changes.
    i = 0;
    for (const { member, side } of this.#healers)
      for (const friend of side) this.#friendly[i++] = this.#distance(member, friend);
    const hits = this.#battle.step(this.#distances, this.#bonus, this.#friendly);
    this.#bonus = 0;
    const state = this.#battle.snapshot();
    this.#display(state);
    for (const [i, ally] of this.#allies.entries()) {
      const target = state.allies[i].target;
      if (!target) continue;
      const enemy = this.#enemies.find((e) => e.id === target);
      if (this.#distance(ally, enemy) > ally.range)
        this.#walk(ally, [enemy.pos.x, enemy.pos.z], delta);
      else ally.object.rotation.y = Math.atan2(enemy.pos.x - ally.pos.x, enemy.pos.z - ally.pos.z);
    }
    if (hits.length) this.#rules.onHits?.(hits, state);
  }
}
