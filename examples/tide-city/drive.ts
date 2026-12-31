import { dimensions } from '../harbor-kit/bounds.mjs';
// Metres along -Z. The same dimensions place the concrete and stop the vehicles.
export const finish = 620;
export const gates = [
  { at: 94, x: 2.1 },
  { at: 268, x: -2.27 },
  { at: 498, x: 2.15 },
];
export const closure = { from: 220, to: 305, divider: 0.27, face: 0.42 };
export const rail = 8.86;
export const coupeBounds = dimensions.coupe;
export const clamp = (n: number, l = 0, h = 1) => Math.max(l, Math.min(h, n));
export function smooth(t: number) {
  t = clamp(t);
  return t * t * (3 - 2 * t);
}
export function trafficX(lane: number, d: number) {
  // Freight takes the outside lane through the works. The inner lane stays open to pass.
  const shift = smooth((d - 115) / 88) * (1 - smooth((d - closure.to - 10) / 68));
  return lane + (-6.45 - lane) * shift;
}
const dt = 1 / 60;
const margin = 0.035;
function vehicles() {
  return Array.from({ length: 20 }, (_, i) => {
    const lane = [
      6.45, 6.45, -6.45, -2.15, 2.15, -6.45, -6.45, -2.15, 6.45, -6.45, -2.15, 6.45, -2.15, -6.45,
      6.45, 2.15, -2.15, 6.45, -6.45, 2.15,
    ][i];
    const d = 28 + i * 32;
    return {
      lane,
      d,
      x: trafficX(lane, d),
      v: 10,
      yaw: 0,
      truck: i % 3 === 0,
      ...(i % 3 === 0 ? dimensions.truck : dimensions.sedan),
    };
  });
}
type Vehicle = ReturnType<typeof vehicles>[number];
export class Drive {
  mode: 'title' | 'run' | 'paused' | 'win' | 'lost' = 'title';
  demo = false;
  x = 2.1;
  d = 0;
  speed = 0;
  steer = 0;
  yaw = 0;
  t = 0;
  hit = 0;
  braking = false;
  blocked = false;
  recovering = false;
  reverseSpeed = 0;
  private recoveryStart = 0;
  private recoveryTime = 0;
  damage = 0;
  passes = 0;
  clock = 42;
  feedback = '';
  flash = 0;
  chase = true;
  traffic = vehicles();
  private touching = new Set<Vehicle | string>();
  start(demo = false) {
    Object.assign(this, new Drive());
    this.mode = 'run';
    this.demo = demo;
  }
  pause() {
    if (this.mode === 'run') this.mode = 'paused';
    else if (this.mode === 'paused') this.mode = 'run';
  }
  message(text: string) {
    this.feedback = text;
    this.flash = 1.7;
  }
  private bump(other: Vehicle | string, impact: number) {
    if (this.touching.has(other)) return;
    this.touching.add(other);
    if (this.hit > 0 || impact < 1.65) return;
    this.hit = 0.62;
    this.damage++;
    this.clock -= 1;
    this.message(other === 'works' ? '路障  /  向左绕行  −1 秒' : '碰撞  /  −1 秒');
  }
  private moveTraffic() {
    // Keep longitudinal order, including through the merge. A turning car yields to a
    // stopped player instead of pushing the player through a rail or a second vehicle.
    const ordered = this.traffic.slice().sort((a, b) => b.d - a.d);
    let front: Vehicle | undefined;
    for (const c of ordered) {
      const maxD = front ? front.d - front.halfLength - c.halfLength - 1.25 : Infinity;
      const gap = this.d - c.d - c.halfLength - coupeBounds.halfLength;
      const near =
        Math.abs(this.x - trafficX(c.lane, Math.min(this.d, c.d + 6))) <
        c.halfWidth + coupeBounds.halfWidth + 0.4;
      const room =
        this.mode === 'run' && near && gap >= 0 ? Math.min(gap - 0.68, maxD - c.d) : maxD - c.d;
      const target = Math.min(10, Math.sqrt(2 * 5 * Math.max(0, room)));
      const speed = clamp(target, c.v - 9 * dt, c.v + 3 * dt);
      const next = Math.max(c.d, Math.min(maxD, c.d + speed * dt));
      const nx = trafficX(c.lane, next);
      const yields =
        this.mode === 'run' &&
        Math.abs(this.x - nx) < c.halfWidth + coupeBounds.halfWidth + margin &&
        Math.abs(this.d - next) < c.halfLength + coupeBounds.halfLength + margin;
      c.v = yields ? 0 : (next - c.d) / dt;
      if (!yields) {
        c.yaw = clamp(Math.atan((nx - c.x) / Math.max(0.00001, next - c.d)), -0.134, 0.134);
        c.d = next;
        c.x = nx;
      }
      front = c;
    }
    if (this.mode === 'title')
      for (const c of ordered)
        if (c.d > 665) {
          c.d -= 640;
          c.x = c.lane;
        }
  }
  private movePlayer(turn: number) {
    const hw = coupeBounds.halfWidth,
      hl = coupeBounds.halfLength;
    const edge = rail - hw - margin;
    const stop = closure.from - closure.face - hl - margin;
    const end = closure.to + closure.face + hl + margin;
    const wall = -closure.divider - hw - margin;
    for (const id of this.touching) {
      const separated =
        typeof id === 'string'
          ? id === 'works'
            ? this.d < stop - 0.35 || this.d > end + 0.35 || this.x < wall - 0.35
            : Math.abs(this.x) < edge - 0.35
          : Math.abs(id.x - this.x) > hw + id.halfWidth + 0.35 ||
            Math.abs(id.d - this.d) > hl + id.halfLength + 0.65;
      if (separated) this.touching.delete(id);
    }
    // At a full stop the left control starts one short reversing manoeuvre.
    // Stay inside the clear lane to the right of the merging traffic, with a rear
    // clearance check even if a future traffic layout changes that assumption.
    if (this.d === stop && this.x > wall && turn < 0 && !this.braking) {
      this.recovering = true;
      this.recoveryStart = this.x;
      this.recoveryTime = 0;
    }
    this.blocked = false;
    this.reverseSpeed = 0;
    if (this.recovering) {
      this.speed = 0;
      if (this.braking) return;
      const shift = this.recoveryStart - gates[1].x;
      const depth = Math.max(2, shift * 1.06);
      const duration = 0.63 + shift * 0.19;
      const u = Math.min(1, (this.recoveryTime + dt) / duration);
      const nx = this.recoveryStart - shift * smooth(u);
      const nd = stop - depth * smooth(u);
      if (
        this.traffic.some(
          (c) =>
            Math.abs(c.x - nx) < hw + c.halfWidth + margin &&
            Math.abs(c.d - nd) < hl + c.halfLength + margin,
        )
      ) {
        this.recovering = false;
        return;
      }
      this.recoveryTime += dt;
      this.reverseSpeed = Math.hypot(this.d - nd, this.x - nx) / dt;
      this.steer = Math.sin(u * 2 * Math.PI);
      this.yaw = 0.12 * Math.sin(u * Math.PI);
      this.d = nd;
      this.x = nx;
      if (u === 1) {
        this.recovering = false;
        this.reverseSpeed = 0;
        this.flash = 0;
      }
      return;
    }
    if (this.d === stop && this.x > wall) {
      this.blocked = true;
      this.speed = 0;
      this.steer = 0;
      this.yaw *= 0.75;
      return;
    }
    this.steer += (turn - this.steer) * 0.155;
    // Sweep sideways first, then forward against the entire lane interval. A blocked
    // component is removed, never resolved by teleporting to the opposite side.
    const lateral = this.steer * Math.min(this.speed * 0.57, 8.6);
    const start = this.x;
    let x = this.x + lateral * dt;
    if (Math.abs(x) > edge) {
      this.bump('rail', Math.abs(lateral));
      x = clamp(x, -edge, edge);
      this.speed = Math.max(0, this.speed - 6 * dt);
    }
    if (this.d > stop && this.d < end && x > wall) {
      this.bump('works', Math.abs(lateral));
      x = wall;
      this.speed = Math.max(0, this.speed - 7 * dt);
    }
    for (const c of this.traffic) {
      const side = hw + c.halfWidth + margin;
      if (Math.abs(c.d - this.d) >= hl + c.halfLength + margin - 1e-7) continue;
      if (Math.abs(c.x - x) < side) {
        x = c.x + Math.sign(start - c.x) * side;
        this.bump(c, Math.abs(lateral));
        this.speed = Math.max(0, this.speed - 4 * dt);
      }
    }
    this.x = x;
    this.yaw +=
      (clamp(Math.atan((x - start) / Math.max(0.13, this.speed * dt)), -0.12, 0.12) - this.yaw) *
      0.26;
    let limit = Infinity,
      obstacle: Vehicle | string = 'works';
    if (this.x > wall && this.d <= stop) limit = stop;
    for (const c of this.traffic) {
      if (c.d <= this.d || Math.abs(c.x - x) >= hw + c.halfWidth + margin - 1e-7) continue;
      const bumper = c.d - hl - c.halfLength - margin;
      if (bumper < limit) {
        limit = bumper;
        obstacle = c;
      }
    }
    if (this.d + this.speed * dt > limit) {
      const lead = typeof obstacle === 'string' ? 0 : obstacle.v;
      this.blocked = obstacle === 'works';
      this.bump(obstacle, this.speed - lead);
      this.speed = Math.min(this.speed, lead);
      this.d = Math.max(this.d, limit);
    } else this.d += this.speed * dt;
  }
  step(gas: boolean, brake: boolean, turn: number) {
    if (this.mode === 'paused' || this.mode === 'lost' || this.mode === 'win') return;
    this.moveTraffic();
    if (this.mode === 'title') return;
    if (this.demo) {
      const aim = this.d < 101 ? gates[0].x : this.d < 337 ? gates[1].x : gates[2].x;
      turn = clamp((aim - this.x) * 0.93 - this.steer * 0.47, -1, 1);
      gas = true;
      brake = false;
    }
    this.braking = brake;
    this.t += dt;
    this.clock -= dt;
    this.hit = Math.max(0, this.hit - dt);
    this.flash = Math.max(0, this.flash - dt);
    this.speed = clamp(
      this.speed + dt * (brake ? -22 : gas ? 11 - this.speed * 0.2 : clamp(19 - this.speed, -5, 6)),
      0,
      35,
    );
    const prev = this.d;
    this.movePlayer(turn);
    for (const g of gates)
      if (prev < g.at && this.d >= g.at) {
        if (Math.abs(this.x - g.x) < 1.95) {
          this.passes++;
          this.clock += 3;
          this.message('穿越信标  /  +3 秒');
        } else this.message('错过信标');
      }
    if (this.clock <= 0) {
      this.clock = 0;
      this.mode = 'lost';
    } else if (this.d >= finish) {
      this.d = finish;
      this.mode = 'win';
    }
  }
}
