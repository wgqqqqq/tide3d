import { GridNavigator } from './navigator.js';
import { Encounter } from './encounter.js';

const controls = new WeakMap();
export function controllerFor(object) {
  return controls.get(object);
}

const text = (s) => typeof s === 'string' && s.trim();
const positive = (n) => Number.isFinite(n) && n > 0;
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

// Walk the cells crossed by a segment between cell centres. Check both
// neighbours on a corner crossing so dialogue and melee cannot cut a wall.
function clear(grid, [x, z], [endX, endZ]) {
  const dx = Math.abs(endX - x),
    dz = Math.abs(endZ - z);
  const sx = Math.sign(endX - x),
    sz = Math.sign(endZ - z);
  let i = 0,
    j = 0;
  if (grid.isBlocked(x, z)) return false;
  while (i < dx || j < dz) {
    const d = (2 * i + 1) * dz - (2 * j + 1) * dx;
    if (!d && (grid.isBlocked(x + sx, z) || grid.isBlocked(x, z + sz))) return false;
    if (d <= 0) {
      x += sx;
      i++;
    }
    if (d >= 0) {
      z += sz;
      j++;
    }
    if (grid.isBlocked(x, z)) return false;
  }
  return true;
}

// The level owns the controller. Patrol and pursuit share a single writer
// for local XZ. Combat, including timers and HP, lives in the Rust encounter.
export class NPC {
  #grid;
  #origin;
  #scale;
  #radius;
  #waypoints;
  #lines;
  #mission;
  #rules;
  #battle;
  #route;
  #goal;
  #active;
  #notify;
  #quest;
  #waypoint = 0;
  #line = -1;
  #assisting;
  #home;
  #returning = false;
  #live = true;

  constructor(
    level,
    id,
    object,
    {
      name = id,
      grid,
      origin = [0, 0],
      cellSize = 1,
      speed = 2,
      patrol = [],
      radius = 2,
      dialogue = [],
      quest,
      combat,
      tags = [],
      enabled = () => true,
      onEvent = () => {},
      persist = true,
    } = {},
  ) {
    this.id = id;
    this.name = name;
    this.object = object;
    const invalid = (part) => {
      throw TypeError('Invalid NPC "' + id + '": ' + part);
    };
    if (
      !object?.isObject3D ||
      controls.has(object) ||
      (object.parent && object.parent !== level.root)
    )
      invalid('expected a free Object3D in the level root');
    if (
      !text(name) ||
      !positive(radius) ||
      typeof enabled !== 'function' ||
      typeof onEvent !== 'function' ||
      !Array.isArray(tags) ||
      !Array.isArray(dialogue) ||
      !dialogue.every(text)
    )
      invalid('name, radius, tags, dialogue or callbacks');
    if (!grid?.isBlocked || !Array.isArray(origin)) invalid('expected a NavGrid and local origin');
    this.#grid = grid;
    this.#origin = [...origin];
    this.#scale = cellSize;
    this.#radius = radius;
    this.#lines = [...dialogue];
    this.#active = enabled;
    this.#notify = onEvent;
    this.#route = new GridNavigator(object, grid, { origin, cellSize, speed });
    this.#home = [object.position.x, object.position.z];
    const validPoint = (p) =>
      Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && this.#cell(...p);
    if (!validPoint(this.#home) || !Array.isArray(patrol) || !patrol.every(validPoint))
      invalid('spawn or patrol outside the grid');
    this.#waypoints = patrol.map((p) => [...p]);
    this.#quest = quest ? 'available' : 'none';
    if (combat && !quest) invalid('combat needs a quest target');
    if (quest) {
      if (
        !text(quest.title) ||
        !text(quest.reward) ||
        !quest.enemy?.isObject3D ||
        quest.enemy === object ||
        quest.enemy.parent !== level.root ||
        !validPoint([quest.enemy.position.x, quest.enemy.position.z])
      )
        invalid('quest needs a title, a distinct enemy in the level root and a reward');
      this.#mission = { ...quest };
      this.#rules = {
        hp: 10,
        damage: 2,
        cooldown: 0.75,
        enemyHp: 8,
        enemyDamage: 1,
        enemyCooldown: 1,
        range: cellSize * 1.15,
        assistDamage: 2,
        assistRange: cellSize * 3,
        ...combat,
      };
      if (!positive(this.#rules.assistRange)) invalid('assistRange');
    }
    level.register(id, object, ['npc', ...tags]);
    level.actor(object);
    controls.set(object, this);
    level.onLeave(() => {
      this.#live = false;
      this.#assisting = null;
      this.#route.stop();
      this.#battle?.dispose();
      controls.delete(object);
    });
    if (persist)
      level.persist('npc:' + id, {
        save: () => this.#save(),
        restore: (data) => {
          try {
            this.#restore(data);
          } catch (cause) {
            const error = new Error('Cannot restore NPC "' + id + '": ' + cause.message, { cause });
            error.code = 'TIDE_NPC_SAVE';
            error.entityId = id;
            throw error;
          }
        },
      });
    if (quest && !this.#battle) this.#battle = new Encounter(this.#rules);
    level.onTick(({ delta }) => this.#step(delta));
  }

  get quest() {
    return this.#quest;
  }
  get hp() {
    return this.#battle?.hp ?? null;
  }
  get maxHp() {
    return this.#rules?.hp ?? null;
  }
  get maxEnemyHp() {
    return this.#rules?.enemyHp ?? null;
  }
  get lastLine() {
    return this.#line >= 0 && this.#line === this.#lines.length - 1;
  }
  get enemyHp() {
    return this.#battle?.enemyHp ?? null;
  }
  get reward() {
    return this.quest === 'completed' ? this.#mission.reward : null;
  }
  get line() {
    return this.#lines[this.#line] ?? null;
  }
  get state() {
    if (this.#line >= 0) return 'dialogue';
    if (this.quest === 'failed') return 'defeated';
    if (this.#route.status === 'blocked') return 'blocked';
    if (this.#returning) return 'returning';
    if (this.quest === 'active') return this.#battle.status;
    if (this.quest === 'ready' || !this.#waypoints.length) return 'idle';
    return 'patrol';
  }
  snapshot() {
    return {
      id: this.id,
      name: this.name,
      state: this.state,
      quest: this.quest,
      title: this.#mission?.title ?? '',
      line: this.line,
      reward: this.reward,
      hp: this.hp,
      maxHp: this.maxHp,
      maxEnemyHp: this.maxEnemyHp,
      enemyHp: this.enemyHp,
      waypoint: this.#waypoint,
    };
  }
  #cell(x, z) {
    const i = Math.round((x - this.#origin[0]) / this.#scale);
    const j = Math.round((z - this.#origin[1]) / this.#scale);
    return i >= 0 && i < this.#grid.width && j >= 0 && j < this.#grid.height ? [i, j] : null;
  }
  #near(a, b, radius) {
    if (a.parent !== b.parent || distance(a.position, b.position) > radius) return false;
    const start = this.#cell(a.position.x, a.position.z),
      end = this.#cell(b.position.x, b.position.z);
    return !!(start && end && clear(this.#grid, start, end));
  }
  canTalk(player) {
    return (
      this.#live &&
      this.#active() &&
      this.quest !== 'active' &&
      !this.#returning &&
      this.quest !== 'completed' &&
      (this.#mission !== undefined || this.#lines.length > 0) &&
      this.#near(player, this.object, this.#radius)
    );
  }
  talk(player) {
    if (!this.canTalk(player)) return false;
    if (this.quest === 'ready') {
      this.#quest = 'completed';
      this.#notify({ type: 'reward' });
      return true;
    }
    const retry = this.quest === 'failed';
    if (!retry && this.#line + 1 < this.#lines.length) {
      this.#line++;
      this.#notify({ type: 'talk' });
      return true;
    }
    this.cancel();
    if (this.#mission) {
      if (retry) {
        this.#battle.dispose();
        this.#battle = new Encounter(this.#rules);
      }
      this.#quest = 'active';
      this.#stop();
      this.#notify({ type: retry ? 'retry' : 'accept' });
    }
    return true;
  }
  cancel() {
    this.#line = -1;
  }
  assist(player) {
    if (
      !this.#live ||
      !this.#active() ||
      this.quest !== 'active' ||
      !this.#near(player, this.#mission.enemy, this.#rules.assistRange)
    )
      return false;
    this.#assisting = player;
    return true;
  }

  #stop() {
    this.#route.stop();
    this.#goal = null;
  }
  #walk([x, z], delta) {
    const cell = this.#cell(x, z);
    if (!cell) {
      this.#stop();
      return false;
    }
    if (!this.#goal || this.#goal[0] !== cell[0] || this.#goal[1] !== cell[1]) {
      this.#route.moveTo(x, z);
      this.#goal = cell;
    }
    const position = this.object.position;
    const px = position.x,
      pz = position.z;
    const status = this.#route.update(delta);
    if (position.x !== px || position.z !== pz)
      this.object.rotation.y = Math.atan2(position.x - px, position.z - pz);
    if (status === 'arrived') this.#stop();
    return status === 'arrived';
  }
  #step(delta) {
    const helper = this.#assisting;
    this.#assisting = null;
    if (!this.#active() || this.line !== null || this.quest === 'failed') return;
    if (this.#returning) {
      if (this.#walk(this.#home, delta)) this.#returning = false;
    } else if (this.quest === 'active') {
      this.#engage(helper, delta);
    } else if (this.quest !== 'ready' && this.#waypoints.length) {
      if (this.#walk(this.#waypoints[this.#waypoint], delta))
        this.#waypoint = (this.#waypoint + 1) % this.#waypoints.length;
    }
  }
  #engage(helper, delta) {
    const { enemy } = this.#mission;
    const pos = enemy.position;
    const here = this.object.position;
    if (enemy.parent !== this.object.parent) return;
    const contact = this.#near(this.object, enemy, this.#rules.range);
    if (contact) {
      this.#stop();
      this.object.rotation.y = Math.atan2(pos.x - here.x, pos.z - here.z);
    } else this.#walk([pos.x, pos.z], delta);
    const assist = !!helper && this.#near(helper, enemy, this.#rules.assistRange);
    const damage = this.#battle.step(contact ? distance(here, pos) : Number.MAX_VALUE, assist);
    const won = this.#battle.status === 'won',
      lost = this.#battle.status === 'lost';
    if (won) {
      this.#quest = 'ready';
      this.#returning = true;
      enemy.visible = false;
    }
    if (lost) this.#quest = 'failed';
    if (damage.hit || damage.counter || damage.assist) this.#notify({ type: 'attack', ...damage });
    if (this.#live && (won || lost)) this.#notify({ type: won ? 'victory' : 'defeat' });
  }

  #save() {
    const { x, z } = this.object.position;
    return {
      version: 1,
      position: [x, z],
      heading: this.object.rotation.y,
      waypoint: this.#waypoint,
      line: this.#line,
      quest: this.quest,
      returning: this.#returning,
      battle: this.#battle?.snapshot() ?? null,
    };
  }
  #restore(s) {
    const bad = () => {
      throw RangeError('Invalid NPC checkpoint for "' + this.id + '"');
    };
    if (
      s?.version !== 1 ||
      !Array.isArray(s.position) ||
      s.position.length !== 2 ||
      !s.position.every(Number.isFinite) ||
      !this.#cell(...s.position) ||
      !Number.isFinite(s.heading) ||
      !Number.isInteger(s.waypoint) ||
      s.waypoint < 0 ||
      s.waypoint >= Math.max(1, this.#waypoints.length) ||
      !Number.isInteger(s.line) ||
      s.line < -1 ||
      s.line >= this.#lines.length ||
      (s.line >= 0 && !['none', 'available'].includes(s.quest)) ||
      typeof s.returning !== 'boolean' ||
      (s.returning && s.quest !== 'ready')
    )
      bad();
    if (this.#mission) {
      const statuses = {
        available: ['chasing'],
        active: ['chasing', 'fighting'],
        ready: ['won'],
        failed: ['lost'],
        completed: ['won'],
      };
      if (!Object.hasOwn(statuses, s.quest) || !statuses[s.quest].includes(s.battle?.status)) bad();
      this.#battle = new Encounter(this.#rules, s.battle);
      this.#mission.enemy.visible = this.enemyHp > 0;
    } else if (s.quest !== 'none' || s.battle !== null) bad();
    this.#quest = s.quest;
    this.#returning = s.returning;
    this.#waypoint = s.waypoint;
    this.#line = s.line;
    this.object.position.x = s.position[0];
    this.object.position.z = s.position[1];
    this.object.rotation.y = s.heading;
  }
}
