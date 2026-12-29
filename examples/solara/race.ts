import { abs, clamp, min, max, sin, mix } from './kit';
import { finish, length, curvature, grid, gap, lapAt, pads } from './course';
export type Mode = 'grid' | 'lights' | 'race' | 'finish';
export type Pilot = { s: number; x: number; v: number; vx: number; braking: boolean };
export type Controls = { steer: number; gas: boolean; brake: boolean; boost: boolean };
export const clock = (ticks: number) => {
  const cs = Math.floor((ticks * 100) / 60);
  const two = (n: number) => String(n).padStart(2, '0');
  return two(Math.floor(cs / 6000)) + ':' + two(Math.floor(cs / 100) % 60) + '.' + two(cs % 100);
};
// Every state change uses a single 60 Hz simulation clock, including the lap timer.
export class Race {
  mode: Mode = 'grid';
  paused = false;
  cars: Pilot[] = Array.from({ length: 6 }, (_, i) => ({
    s: grid + 4.92 * i,
    x: i === 0 ? 0 : i % 2 ? -3.48 : 3.48,
    v: 0,
    vx: 0,
    braking: false,
  }));
  get you() {
    return this.cars[0];
  }
  get lap() {
    return lapAt(this.you.s);
  }
  get rank() {
    return 1 + this.cars.slice(1).filter((c) => c.s > this.you.s).length;
  }
  lights = 0;
  time = 0;
  split = 0;
  juice = 65;
  boost = false;
  message = '';
  hint = 0;
  bump = 0;
  hits = 0;
  rings = 0;
  newBest = false;
  private contact = 0;
  private empty = false;
  private padDelay = 0;
  private wallDelay = 0;
  constructor(
    public best = 0,
    private sound: (name: string) => void = () => {},
  ) {}
  begin() {
    if (this.mode !== 'grid') return;
    this.mode = 'lights';
    this.lights = 126;
    this.sound('light');
  }
  notice(value: string, duration: number) {
    this.message = value;
    this.hint = duration;
  }
  private impact() {
    this.bump = 13;
    this.hits++;
    this.sound('hit');
  }
  private opponents() {
    for (let id = 1; id < 6; id++) {
      const a = this.cars[id],
        bend = curvature(a.s + 13);
      const lane = id % 2 ? -3.45 : 3.45;
      let target = mix(
        lane,
        clamp(lane * 0.57 + bend * 56 + 1.27 * sin(a.s * 0.025 + id * 1.43), -4.4, 4.4),
        clamp((a.s - 20) / 110, 0, 1),
      );
      let cruise =
        [0, 41.7, 44.6, 47.2, 50.8, 54.3][id] -
        min(10, abs(bend) * 312) +
        1.45 * sin(a.s / 45 + id);
      // Pick an overtaking lane before slowing for traffic.
      for (let j = 0; j < 6; j++) {
        const b = this.cars[j],
          lead = gap(b.s, a.s);
        if (a.s < 20 || id === j || lead <= 0 || lead > 19 || abs(a.x - b.x) > 2.68) continue;
        const side = b.x > 2 ? -1 : b.x < -2 ? 1 : a.x < b.x ? -1 : 1;
        target = clamp(b.x + side * 3.7, -4.7, 4.7);
        if (lead < 6.9 && abs(a.x - b.x) < 2.18) cruise = min(cruise, max(0, b.v - 2));
      }
      a.vx = mix(a.vx, clamp((target - a.x) * 2.7, -5.6, 5.6), 0.087);
      a.x += a.vx / 60;
      a.braking = cruise + 3 < a.v;
      a.v += clamp(cruise - a.v, -0.36, (11.7 + id * 0.78) / 60);
      a.s += a.v / 60;
    }
  }
  tick(input: Controls) {
    if (this.paused || this.mode === 'grid' || this.mode === 'finish') return;
    const p = this.you;
    if (this.mode === 'lights') {
      this.lights--;
      if (this.lights === 0) {
        this.mode = 'race';
        this.sound('launch');
        p.v = input.gas ? 7 : 3;
        this.notice('GO!', 35);
      } else if (this.lights % 42 === 0) this.sound('light');
      return;
    }
    this.time++;
    if (this.hint > 0) this.hint--;
    if (this.bump > 0) this.bump--;
    if (this.padDelay > 0) this.padDelay--;
    if (this.contact > 0) this.contact--;
    if (this.wallDelay > 0) this.wallDelay--;
    this.opponents();
    const wasBoosting = this.boost;
    if (!input.boost || this.juice >= 20) this.empty = false;
    this.boost = input.boost && this.juice > 0 && !this.empty && !input.brake;
    if (this.boost && !wasBoosting) this.sound('jet');
    const bend = curvature(p.s + 2);
    const draft = this.cars.slice(1).some((c) => {
      const d = gap(c.s, p.s);
      return d > 4 && d < 19 && abs(p.x - c.x) < 1.65;
    });
    this.juice = clamp(
      this.juice + (this.boost ? -25 : p.v < 5 ? 0 : draft ? 9 : 1.8) / 60,
      0,
      100,
    );
    if (this.juice === 0) this.empty = true;
    p.braking = input.brake;
    const thrust = p.braking ? -34 : this.boost ? 26 : input.gas ? 17.6 - 0.21 * p.v : -4.9;
    p.v = clamp(p.v + thrust / 60, 0, this.boost ? 74 : max(56, p.v - 0.35));
    const centrifugal = bend * p.v * p.v * 0.086;
    const steerPower = min(p.v * 0.64, 9.9 + p.v * 0.045);
    p.vx = mix(p.vx, clamp(input.steer * steerPower - centrifugal, -17, 17), 0.126);
    p.x += p.vx / 60;
    if (abs(p.x) > 5.55) {
      const side = Math.sign(p.x);
      p.x = side * 5.53;
      p.vx = -side * min(4, p.v * 0.12);
      if (this.wallDelay === 0 && p.v > 14) {
        this.impact();
        p.v *= 0.68;
        this.wallDelay = 43;
      }
      p.v = max(0, p.v - 0.21);
    }
    const prev = p.s;
    p.s += (p.v * (1 + clamp(bend * p.x, -0.084, 0.084))) / 60;
    for (const pad of pads) {
      if (!this.padDelay && abs(gap(p.s, pad.s)) < 2 && abs(p.x - pad.x) < 1.66) {
        this.padDelay = 50;
        this.rings++;
        this.juice = min(100, this.juice + 30);
        p.v = min(74, p.v + 8);
        this.notice('NITRO  +30', 51);
        this.sound('charge');
      }
    }
    for (let i = 1; i < 6; i++) {
      const ai = this.cars[i];
      const ds = gap(ai.s, p.s),
        dx = p.x - ai.x;
      if (abs(ds) >= 4.33 || abs(dx) >= 2.05) continue;
      if (ds > 3.4 && p.v >= ai.v) {
        p.s = max(prev, p.s + ds - 4.34);
        if (!this.contact) p.v = max(0, min(p.v, ai.v - 3));
      } else if (ds < -3.4) {
        ai.s += abs(ds) - 4.34;
        ai.v = min(p.v, ai.v);
      } else {
        const side = dx > 0 ? 1 : -1;
        p.x = clamp(p.x + side * (2.06 - abs(dx)) * 0.5, -5.5, 5.5);
        ai.x = clamp(p.x - side * 2.06, -5.5, 5.5);
        p.vx = side * 3.6;
        ai.vx = -side * 3.6;
      }
      if (!this.contact) {
        this.impact();
        this.contact = 36;
      }
    }
    if (prev < length && p.s >= length) {
      this.split = this.time;
      this.notice('FINAL LAP', 82);
      this.sound('charge');
    }
    if (p.s >= finish) {
      this.mode = 'finish';
      this.boost = false;
      this.newBest = !this.best || this.time < this.best;
      if (this.newBest) this.best = this.time;
      this.sound('finish');
    }
  }
}
