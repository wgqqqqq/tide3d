// Test-only driver. Read the road and vehicle state, and deliver keyboard edges to
// the same input controller as the player. Never move the car or advance time here.
export function createDriver(engine, spline, send) {
  const points = spline.getAllSamples();
  const speeds = points.map((p, i) => {
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(points.length - 1, i + 1)];
    const curvature = Math.hypot(b.tangentX - a.tangentX, b.tangentZ - a.tangentZ) / (b.s - a.s);
    return Math.min(20, Math.sqrt(4 / curvature));
  });
  // Plan braking backwards, allowing 4 m/s² before the next bend.
  for (let i = speeds.length - 2; i >= 0; --i) {
    const distance = points[i + 1].s - points[i].s;
    speeds[i] = Math.min(speeds[i], Math.sqrt(speeds[i + 1] ** 2 + 8 * distance));
  }
  let s = 0;
  let index = 0;
  const held = new Set();
  function key(code, down) {
    if (held.has(code) === down) return;
    if (down) held.add(code);
    else held.delete(code);
    send(code, down);
  }
  function step() {
    if (engine.timer.state !== 'running') return step.release();
    const { pos, heading, speedMs, steer } = engine.vehicle.state;
    s = spline.projectFrenet(pos.x, pos.z, s).s;
    while (index > 0 && points[index].s > s) --index;
    while (index + 1 < points.length && points[index + 1].s <= s) ++index;
    const target = spline.getSampleAtS(s + Math.max(5, speedMs * 0.55));
    const dx = target.x - pos.x;
    const dz = target.z - pos.z;
    const lateral = dx * Math.cos(heading) - dz * Math.sin(heading);
    const curvature = (2 * lateral) / Math.max(1, dx * dx + dz * dz);
    const { wheelbase, maxSteerAngle } = engine.vehicle.car;
    const wheel = Math.atan(wheelbase * curvature) / maxSteerAngle;
    // Compensate for speed-dependent steering and the keyboard ramp. In this
    // game an increasing heading points towards the driver’s left.
    const command = wheel * 1.3 - steer;
    key('ArrowLeft', command > 0.035);
    key('ArrowRight', command < -0.035);
    key('ArrowUp', speedMs < speeds[index] + (held.has('ArrowUp') ? 0 : -0.4));
    key('ArrowDown', speedMs > speeds[index] + (held.has('ArrowDown') ? 0.1 : 0.5));
  }
  step.release = () => {
    for (const code of held) key(code, false);
  };
  return step;
}
