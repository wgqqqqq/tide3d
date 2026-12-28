import { GridNavigator } from './navigator.js';

const validHour = (n) => Number.isFinite(n) && n >= 0 && n < 24;
const validWeather = (w) => typeof w === 'string' && w.trim().length > 0;
const positive = (n) => Number.isFinite(n) && n > 0;

// All values are derived from whole fixed ticks. No wall clock or random
// weather generator is consulted, including after a game reload.
export class WorldClock {
  #ticks;
  #period;
  #weather;
  #remaining = 0;
  #normal;
  constructor({ hour = 12, daySeconds = 240, weather = 'clear' } = {}) {
    const period = Math.round(daySeconds * 60);
    if (
      !validHour(hour) ||
      !positive(daySeconds) ||
      !Number.isSafeInteger(period) ||
      period < 24 ||
      !validWeather(weather)
    )
      throw TypeError(
        'Expected a finite hour in [0,24), a day of at least 24 ticks and a weather name',
      );
    this.#period = period;
    this.#ticks = Math.floor((hour / 24) * period);
    this.#normal = this.#weather = weather;
  }
  get hour() {
    return ((this.#ticks % this.#period) * 24) / this.#period;
  }
  get day() {
    return 1 + Math.floor(this.#ticks / this.#period);
  }
  get weather() {
    return this.#weather;
  }
  setWeather(name, seconds = 0) {
    const ticks = Math.ceil(seconds * 60);
    if (
      !validWeather(name) ||
      !Number.isFinite(seconds) ||
      seconds < 0 ||
      !Number.isSafeInteger(ticks)
    )
      throw TypeError('Expected a weather name and nonnegative duration');
    this.#weather = name;
    this.#remaining = ticks;
  }
  #advance(ticks) {
    if (!Number.isSafeInteger(this.#ticks + ticks)) throw RangeError('World clock overflow');
    this.#ticks += ticks;
    if (this.#remaining) {
      this.#remaining = Math.max(0, this.#remaining - ticks);
      if (!this.#remaining) this.#weather = this.#normal;
    }
  }
  step() {
    this.#advance(1);
  }
  advanceTo(hour) {
    if (!validHour(hour)) throw RangeError('Invalid hour');
    const target = Math.floor((hour / 24) * this.#period);
    this.#advance((target - (this.#ticks % this.#period) + this.#period) % this.#period);
  }
  snapshot() {
    return {
      version: 1,
      ticks: this.#ticks,
      period: this.#period,
      day: this.day,
      hour: this.hour,
      weather: this.weather,
      remaining: this.#remaining,
    };
  }
  restore(s) {
    if (
      s?.version !== 1 ||
      s.period !== this.#period ||
      !Number.isSafeInteger(s.ticks) ||
      s.ticks < 0 ||
      !validWeather(s.weather) ||
      !Number.isSafeInteger(s.remaining) ||
      s.remaining < 0
    )
      throw TypeError('Invalid world clock save');
    this.#ticks = s.ticks;
    this.#weather = s.weather;
    this.#remaining = s.remaining;
  }
}

// Author the destination once. The escorted character waits for the leader,
// replans on grid edits and keeps its own position through checkpoints.
export class Escort {
  #leader;
  #object;
  #distance;
  #nav;
  #destination;
  #status = 'idle';
  #live = true;
  constructor(
    level,
    id,
    object,
    {
      leader,
      grid,
      origin,
      cellSize,
      speed = 4,
      radius = 5,
      destination,
      enabled = () => true,
      onArrive,
    },
  ) {
    if (
      !leader?.isObject3D ||
      leader === object ||
      !positive(radius) ||
      typeof enabled !== 'function' ||
      (onArrive !== undefined && typeof onArrive !== 'function') ||
      !Array.isArray(destination) ||
      destination.length !== 2 ||
      (object?.parent && object.parent !== level.root) ||
      (leader.parent && leader.parent !== level.root)
    )
      throw TypeError(
        'Expected a distinct leader, a local destination and a positive escort radius',
      );
    this.#object = object;
    this.#leader = leader;
    this.#distance = radius;
    this.#destination = [...destination];
    this.#nav = new GridNavigator(object, grid, { origin, cellSize, speed });
    this.#nav.moveTo(...destination).stop();
    level.actor(level.register(id, object, ['escort']));
    level.onLeave(() => {
      this.#live = false;
      this.#nav.stop();
    });
    level.persist('escort:' + id, {
      save: () => this.snapshot(),
      restore: (state) => {
        try {
          if (
            state?.version !== 1 ||
            !['idle', 'moving', 'waiting', 'blocked', 'arrived'].includes(state.status) ||
            !Array.isArray(state.position) ||
            state.position.length !== 2
          )
            throw TypeError('Invalid escort checkpoint');
          this.#nav.moveTo(...state.position).stop();
          [object.position.x, object.position.z] = state.position;
          this.#status = state.status;
          if (this.#status !== 'idle' && this.#status !== 'arrived')
            this.#nav.moveTo(...destination);
        } catch (cause) {
          throw Object.assign(new Error('Cannot restore escort ' + id, { cause }), {
            code: 'TIDE_WORLD_SAVE',
          });
        }
      },
    });
    level.onTick(({ delta }) => {
      if (!enabled() || this.#status === 'idle' || this.#status === 'arrived') return;
      if (!this.#near()) {
        this.#status = 'waiting';
        return;
      }
      const p = object.position,
        { x, z } = p;
      this.#status = this.#nav.update(delta);
      if (x !== p.x || z !== p.z) object.rotation.y = Math.atan2(p.x - x, p.z - z);
      if (this.#status === 'arrived') onArrive?.();
    });
  }
  #near() {
    const p = this.#object.position,
      l = this.#leader.position;
    return Math.hypot(p.x - l.x, p.z - l.z) <= this.#distance;
  }
  get status() {
    return this.#status;
  }
  start() {
    if (!this.#live || this.#status !== 'idle' || !this.#near()) return false;
    this.#status = this.#nav.moveTo(...this.#destination).status;
    return true;
  }
  snapshot() {
    const { x, z } = this.#object.position;
    return { version: 1, status: this.#status, position: [x, z] };
  }
}
