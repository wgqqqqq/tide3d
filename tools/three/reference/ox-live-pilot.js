// QA only. Use player inputs, with no access to the bike's physics writes.
export function makePilot({ input, track, playerBike: bike, race }, send) {
  const down = new Set();
  const key = (code, pressed) => {
    if (down.has(code) === pressed) return;
    if (pressed) down.add(code);
    else down.delete(code);
    send(code, pressed);
  };
  let best = 0,
    since = 0;
  const ride = () => {
    if (race.state !== 'racing' || race.player.finishTime || bike.crashed) return ride.release();
    const p = race.player;
    const s = p.progressS;
    if (s > best + 2) {
      best = s;
      since = 0;
    }
    since++;
    const lat = track.lateralOffset(bike.pos, p.hintIdx);
    if (Math.abs(lat) > 17 || since > 120) {
      ride.release();
      send('KeyT', true);
      send('KeyT', false);
      since = 0;
      return;
    }
    const { speed, pos, vel } = bike;
    const look = Math.max(8, speed * 1.25);
    const target = track.samples[track.sampleIndexAtS(s + look)].p;
    const dx = target.x - pos.x,
      dz = target.z - pos.z;
    const length = Math.max(0.01, Math.hypot(dx, dz));
    const bend = Math.abs(track.curvatureAhead(p.hintIdx, look * 1.4));
    const targetV = Math.max(6, Math.min(16, Math.sqrt((4 * look) / Math.max(0.01, bend))));
    const yaw = Math.atan2(
      (targetV * dx) / length - 0.7 * vel.x,
      (targetV * dz) / length - 0.7 * vel.z,
    );
    const err = bike.yaw - yaw;
    const steer = Math.atan2(Math.sin(err), Math.cos(err)) - 0.13 * input.steer;
    key('KeyD', steer > 0.022);
    key('KeyA', steer < -0.022);
    key('KeyW', bike.onGround && speed < targetV && Math.abs(steer) < 1);
    key('KeyS', bike.onGround && (speed > targetV + 1 || (Math.abs(steer) > 1.5 && speed > 5)));
  };
  ride.release = () => {
    for (const code of down) key(code, false);
  };
  return ride;
}
