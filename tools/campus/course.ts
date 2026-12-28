// Arc length in metres. A path sample gives the road centre and the yaw of a
// vehicle facing local -Z. The local X axis points to the driver's right.
export const radius = 120,
  half = 192;
const straight = 2 * half,
  arc = Math.PI * radius;
export const lap = 2 * (straight + arc);
export function road(distance: number, offset = 0) {
  const d = (((distance + 120) % lap) + lap) % lap;
  let x = 0,
    z = 0,
    a = 0;
  if (d < straight) z = half - d;
  else if (d < straight + arc) {
    a = -(d - straight) / radius;
    x = radius * (1 - Math.cos(a));
    z = -half + radius * Math.sin(a);
  } else if (d < straight * 2 + arc) {
    x = 2 * radius;
    z = -half + (d - straight - arc);
    a = -Math.PI;
  } else {
    a = -(d - straight * 2 - arc) / radius - Math.PI;
    x = radius * (1 - Math.cos(a));
    z = half + radius * Math.sin(a);
  }
  return { x: x + Math.cos(a) * offset, z: z - Math.sin(a) * offset, a };
}
export function verge(x: number, z: number) {
  return Math.hypot(x - radius, Math.max(0, Math.abs(z) - half)) - radius;
}

// Pairs of gates are far enough apart to change lanes at full speed.
export const stops = Array.from({ length: 28 }, (_, i) => ({
  at: 30 + 53 * i,
  parcel: [0, -4, 0, 4, 4, 0, -4][i % 7],
  barrier: [4, 0, -4, 0, -4, 4, 0][i % 7],
}));
export class Run {
  distance = 0;
  lane = 0;
  target = 0;
  next = 0;
  score = 0;
  lives = 3;
  get done() {
    return this.distance >= lap || this.lives === 0;
  }
  steer(normalized: number) {
    this.target = Math.min(5, Math.max(-5, normalized * 12));
  }
  step(dt: number) {
    if (this.done) return;
    this.distance = Math.min(lap, this.distance + dt * 19);
    this.lane += Math.max(-13 * dt, Math.min(13 * dt, this.target - this.lane));
    const gate = stops[this.next];
    if (gate && this.distance >= gate.at) {
      if (Math.abs(this.lane - gate.parcel) < 1.55) this.score++;
      if (Math.abs(this.lane - gate.barrier) < 1.6) this.lives--;
      this.next++;
    }
  }
}
