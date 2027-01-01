// The shift clock belongs to the saved network, not the renderer or the host.
const PERIOD = 900;
const WINDOW = 360;
const COOLDOWN = 24;
const RAID_X = [0, 64, -64, 128, -128];

export const initialWatch = {
  hp: 3,
  repelled: 0,
  lastRepelledWave: 0,
  lastStrikeTick: -COOLDOWN,
  ignited: 0,
};
type Keeper = typeof initialWatch & { x: number; z: number };

export function result(s: Keeper): 'guard' | 'won' | 'lost' {
  return s.ignited > 0 ? 'won' : s.hp <= 0 ? 'lost' : 'guard';
}

export function cooldown(s: Keeper, tick: number) {
  return Math.max(0, s.lastStrikeTick + COOLDOWN - tick);
}

export function raidAt(s: Keeper, tick: number) {
  const wave = Math.floor(tick / PERIOD) + 1;
  const remaining = PERIOD - (tick % PERIOD);
  if (result(s) !== 'guard' || remaining > WINDOW || s.lastRepelledWave === wave) return null;
  const x = RAID_X[(wave - 1) % RAID_X.length];
  const z = wave % 2 === 1 ? 8 : -8;
  const dx = x - s.x / 10,
    dz = z - s.z / 10;
  const distance = Math.hypot(dx, dz);
  return {
    wave,
    x,
    z,
    distance,
    remaining,
    inRange: distance <= 18,
    direction:
      Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'EAST' : 'WEST') : dz > 0 ? 'SOUTH' : 'NORTH',
    progress: (WINDOW - remaining) / (WINDOW - 1),
  };
}

// A miss also spends the swing. Resolve the last possible hit before applying
// damage, and resolve lethal damage before allowing the lamp to be lit.
export function defend(s: Keeper, tick: number, strike: boolean) {
  const raid = raidAt(s, tick);
  if (strike && cooldown(s, tick) === 0) {
    s.lastStrikeTick = tick;
    if (raid?.inRange) {
      s.repelled++;
      s.lastRepelledWave = raid.wave;
      return;
    }
  }
  if (raid?.remaining === 1) s.hp--;
}

export function validWatch(s: Keeper, tick: number, arrived?: number) {
  const finished = Math.floor((tick + 1) / PERIOD);
  const wave = Math.floor(tick / PERIOD) + 1;
  const defended = s.lastRepelledWave > finished ? 1 : 0;
  return (
    [s.hp, s.repelled, s.lastRepelledWave, s.lastStrikeTick, s.ignited].every(
      Number.isSafeInteger,
    ) &&
    (s.lastStrikeTick === -COOLDOWN || (s.lastStrikeTick > 0 && s.lastStrikeTick <= tick)) &&
    s.repelled >= 0 &&
    s.repelled <= s.lastRepelledWave &&
    s.lastRepelledWave <= wave &&
    (s.repelled === 0) === (s.lastRepelledWave === 0) &&
    (s.repelled === 0 || s.lastStrikeTick >= s.lastRepelledWave * PERIOD - WINDOW) &&
    s.hp >= 0 &&
    s.hp <= 3 &&
    s.hp === 3 - finished + s.repelled - defended &&
    (s.ignited === 0 ||
      (s.hp > 0 && arrived !== undefined && s.ignited >= arrived && s.ignited === tick))
  );
}
