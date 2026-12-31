// Pure fixed-step rules for 《南港夜航》. No Three.js or host imports live here,
// so the flight model, collisions and win/lose conditions can be replayed by Node.

export type RunMode = 'title' | 'flying' | 'won' | 'lost';
export type LoseReason = 'time' | 'hull';
export type FlightEvent =
  | { type: 'collect'; index: number; count: number; x: number; y: number; z: number }
  | { type: 'hit'; x: number; y: number; z: number; hull: number; what: string }
  | { type: 'win'; timeLeft: number; hull: number; hits: number }
  | { type: 'lose'; reason: LoseReason; count: number; timeLeft: number; hits: number }
  | { type: 'warning'; text: string };

export interface FlightInput {
  /** +1 turns left, -1 turns right. */
  turn: number;
  /** +1 climbs, -1 descends. */
  climb: number;
  boost: boolean;
}

export interface BeaconDef {
  x: number;
  y: number;
  z: number;
  name: string;
}

export interface BuoyDef {
  x: number;
  z: number;
  sway: number;
  phase: number;
  speed: number;
}

export interface MarkerDef {
  x: number;
  z: number;
  height: number;
}

export interface BoxObstacle {
  name: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface FlightState {
  mode: RunMode;
  x: number;
  y: number;
  z: number;
  /** Radians around +Y. Zero faces -Z. Positive yaw turns left (-X). */
  yaw: number;
  yawRate: number;
  climbVel: number;
  speed: number;
  boost: number;
  boosting: boolean;
  /** Holding boost after a full drain waits for release before engaging again. */
  boostDepleted: boolean;
  timeLeft: number;
  elapsed: number;
  hull: number;
  hits: number;
  collected: boolean[];
  count: number;
  hitCooldown: number;
  edgeWarn: number;
  edgeCool: number;
  shake: number;
  flash: number;
  loseReason: LoseReason | null;
  edgeMessage: 'left' | 'right' | 'near' | 'far' | null;
  boostWarnCooldown: number;
}

export const RULES = {
  timeLimit: 90,
  hull: 3,
  baseSpeed: 8.4,
  boostSpeed: 14.2,
  turnRate: 1.9,
  climbRate: 4.7,
  boostDrain: 31,
  boostRegen: 15,
  beaconBoost: 18,
  invulnerable: 1.25,
  hitTimePenalty: 2,
  playerRadius: 1.15,
  beaconReach: 2.2,
  limits: { minX: -20.1, maxX: 20.1, minY: 2.15, maxY: 12.6, minZ: -83.5, maxZ: 80 },
} as const;

export const START = { x: 0, y: 5.4, z: 76, yaw: 0 } as const;

export const BEACONS: readonly BeaconDef[] = [
  { x: 0, y: 5.4, z: 62, name: '01 GATE' },
  { x: -8.5, y: 7.2, z: 44, name: '02 MOORING' },
  { x: -13.5, y: 4.2, z: 24, name: '03 QUAY' },
  { x: -5.5, y: 10.2, z: 8, name: '04 CRANE TOP' },
  { x: 3.2, y: 4.6, z: -14, name: '05 UNDERPASS' },
  { x: 11.2, y: 8.8, z: -30, name: '06 DECK' },
  { x: -7.5, y: 6.2, z: -53, name: '07 BREAKWATER' },
  { x: 0, y: 8.2, z: -73, name: '08 BRIDGE' },
];

export const BUOYS: readonly BuoyDef[] = [
  { x: -4.0, z: 54.5, sway: 2.2, phase: 0.0, speed: 0.55 },
  { x: -1.5, z: 17.0, sway: 2.0, phase: 1.1, speed: 0.62 },
  { x: -6.5, z: -22.0, sway: 2.5, phase: 2.4, speed: 0.48 },
  { x: 4.0, z: -46.0, sway: 2.8, phase: 0.7, speed: 0.58 },
];

export const MARKERS: readonly MarkerDef[] = [
  { x: -17.2, z: 2.0, height: 8.6 },
  { x: 17.6, z: -55.0, height: 8.0 },
];

export const BUOY_RADIUS = 0.95;
export const BUOY_TOP = 4.3;
export const MARKER_RADIUS = 0.62;

// Every box is in world metres. They follow the visible things built in world.ts.
export const BOXES: readonly BoxObstacle[] = [
  // Docked freighter. The long hull fills the right half of the fairway.
  { name: 'FREIGHTER', minX: 6.4, maxX: 18.9, minY: 0, maxY: 26, minZ: -19.5, maxZ: 59.5 },
  // Floating container barge below the left crane.
  { name: 'BARGE A', minX: -7.1, maxX: 4.1, minY: 0, maxY: 6.2, minZ: 26.9, maxZ: 41.1 },
  // Gantry gate on a floating service deck.
  { name: 'SERVICE DECK', minX: -10.2, maxX: 12.2, minY: 0, maxY: 0.92, minZ: -8.2, maxZ: -1.8 },
  { name: 'GANTRY LEG', minX: -8.78, maxX: -8.18, minY: 0.9, maxY: 9.5, minZ: -5.5, maxZ: -4.5 },
  { name: 'GANTRY LEG', minX: 10.18, maxX: 10.78, minY: 0.9, maxY: 9.5, minZ: -5.5, maxZ: -4.5 },
  { name: 'GANTRY BEAM', minX: -9.1, maxX: 11.1, minY: 8.0, maxY: 9.8, minZ: -5.7, maxZ: -4.3 },
  // Second container barge under beacon 06.
  { name: 'BARGE B', minX: 6.4, maxX: 17.6, minY: 0, maxY: 6.2, minZ: -37.5, maxZ: -22.5 },
  // Low stone pier reaching out from the left quay.
  { name: 'BREAKWATER', minX: -20.5, maxX: -10.7, minY: 0, maxY: 3.0, minZ: -60.5, maxZ: -51.5 },
  // Finish gate pylons and header at the far end of the fairway.
  { name: 'GATE PYLON', minX: -16.2, maxX: -14.8, minY: 0, maxY: 14.8, minZ: -79.7, maxZ: -78.3 },
  { name: 'GATE PYLON', minX: 14.8, maxX: 16.2, minY: 0, maxY: 14.8, minZ: -79.7, maxZ: -78.3 },
  { name: 'GATE HEADER', minX: -16.5, maxX: 16.5, minY: 13.6, maxY: 14.9, minZ: -79.7, maxZ: -78.3 },
];

export function buoyX(def: BuoyDef, time: number): number {
  return def.x + Math.sin(time * def.speed + def.phase) * def.sway;
}

export function createState(mode: RunMode = 'title'): FlightState {
  return {
    mode,
    x: START.x,
    y: START.y,
    z: START.z,
    yaw: START.yaw,
    yawRate: 0,
    climbVel: 0,
    speed: RULES.baseSpeed,
    boost: 100,
    boosting: false,
    boostDepleted: false,
    timeLeft: RULES.timeLimit,
    elapsed: 0,
    hull: RULES.hull,
    hits: 0,
    collected: BEACONS.map(() => false),
    count: 0,
    hitCooldown: 0,
    edgeWarn: 0,
    edgeCool: 0,
    shake: 0,
    flash: 0,
    loseReason: null,
    edgeMessage: null,
    boostWarnCooldown: 0,
  };
}

export function startRun(state: FlightState): void {
  const fresh = createState('flying');
  for (const key of Object.keys(fresh) as (keyof FlightState)[]) {
    (state as unknown as Record<string, unknown>)[key] = fresh[key];
  }
}

export function targetBeacon(state: FlightState): number {
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < BEACONS.length; i++) {
    if (state.collected[i]) continue;
    const b = BEACONS[i];
    const dx = b.x - state.x;
    const dy = b.y - state.y;
    const dz = b.z - state.z;
    const d = dx * dx + dy * dy + dz * dz;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** Relative direction from the nose to a world point: negative is left. */
export function relativeBearing(state: FlightState, x: number, z: number): number {
  const dx = x - state.x;
  const dz = z - state.z;
  // Nose forward is (-sin(yaw), -cos(yaw)); right is (cos(yaw), -sin(yaw)).
  const right = dx * Math.cos(state.yaw) - dz * Math.sin(state.yaw);
  const forward = -dx * Math.sin(state.yaw) - dz * Math.cos(state.yaw);
  return Math.atan2(right, forward);
}

export function directionWords(bearing: number): string {
  const a = Math.abs(bearing);
  if (a < 0.42) return 'AHEAD';
  if (a > 2.72) return 'BEHIND';
  return bearing < 0 ? 'LEFT' : 'RIGHT';
}

export function rating(state: FlightState): string {
  if (state.mode !== 'won') return '-';
  if (state.hits === 0 && state.timeLeft >= 24) return 'S';
  if (state.hits <= 1 && state.timeLeft >= 12) return 'A';
  if (state.hits <= 2 && state.timeLeft > 0) return 'B';
  return 'C';
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function applyHit(state: FlightState, what: string, px: number, py: number, pz: number, events: FlightEvent[]): void {
  state.hits++;
  state.hull = Math.max(0, state.hull - 1);
  state.timeLeft = Math.max(0, state.timeLeft - RULES.hitTimePenalty);
  state.hitCooldown = RULES.invulnerable;
  state.shake = 1;
  state.flash = 1;
  state.yawRate *= -0.25;
  state.speed *= 0.55;
  events.push({ type: 'hit', x: px, y: py, z: pz, hull: state.hull, what });
  if (state.hull <= 0) {
    state.mode = 'lost';
    state.loseReason = 'hull';
    events.push({ type: 'lose', reason: 'hull', count: state.count, timeLeft: state.timeLeft, hits: state.hits });
  } else if (state.timeLeft <= 0) {
    state.mode = 'lost';
    state.loseReason = 'time';
    events.push({ type: 'lose', reason: 'time', count: state.count, timeLeft: 0, hits: state.hits });
  } else {
    events.push({ type: 'warning', text: `HIT! ${what} / HULL -1  TIME -2S` });
  }
}

/** Pushes the craft sphere out of one AABB. Returns true on any overlap. */
function resolveBox(state: FlightState, b: BoxObstacle, r: number): boolean {
  const px = state.x;
  const py = state.y;
  const pz = state.z;
  const cx = clamp(px, b.minX, b.maxX);
  const cy = clamp(py, b.minY, b.maxY);
  const cz = clamp(pz, b.minZ, b.maxZ);
  let nx = px - cx;
  let ny = py - cy;
  let nz = pz - cz;
  const d2 = nx * nx + ny * ny + nz * nz;
  if (d2 >= r * r) return false;
  if (d2 > 1e-9) {
    const d = Math.sqrt(d2);
    const push = r - d + 0.002;
    state.x += (nx / d) * push;
    state.y += (ny / d) * push;
    state.z += (nz / d) * push;
    return true;
  }
  // Centre is inside the box: leave through the nearest face.
  const picks: [number, number][] = [
    [px - b.minX + r, 0], // -X
    [b.maxX - px + r, 1], // +X
    [py - b.minY + r, 2], // -Y
    [b.maxY - py + r, 3], // +Y
    [pz - b.minZ + r, 4], // -Z
    [b.maxZ - pz + r, 5], // +Z
  ];
  picks.sort((a, c) => a[0] - c[0]);
  const [amount, face] = picks[0];
  if (face === 0) state.x -= amount;
  else if (face === 1) state.x += amount;
  else if (face === 2) state.y -= amount;
  else if (face === 3) state.y += amount;
  else if (face === 4) state.z -= amount;
  else state.z += amount;
  return true;
}

/** Sphere vs vertical cylinder with a rounded top, used for buoys and markers. */
function resolveCylinder(state: FlightState, cx: number, cz: number, radius: number, top: number, r: number): boolean {
  const py = clamp(state.y, 0, top);
  let dx = state.x - cx;
  let dy = state.y - py;
  let dz = state.z - cz;
  const reach = radius + r;
  const d2 = dx * dx + dy * dy + dz * dz;
  if (d2 >= reach * reach) return false;
  if (d2 > 1e-9) {
    const d = Math.sqrt(d2);
    const push = reach - d + 0.002;
    state.x += (dx / d) * push;
    state.y += (dy / d) * push;
    state.z += (dz / d) * push;
  } else {
    // Centre on the axis: push toward the middle of the fairway (+X).
    state.x += reach;
  }
  return true;
}

export function stepFlight(state: FlightState, input: FlightInput, dt: number, events: FlightEvent[] = []): FlightEvent[] {
  if (state.mode !== 'flying') return events;
  state.elapsed += dt;
  const limits = RULES.limits;

  state.hitCooldown = Math.max(0, state.hitCooldown - dt);
  state.edgeCool = Math.max(0, state.edgeCool - dt);
  state.shake = Math.max(0, state.shake - dt * 2.8);
  state.flash = Math.max(0, state.flash - dt * 3.6);
  state.boostWarnCooldown = Math.max(0, state.boostWarnCooldown - dt);
  state.edgeWarn = Math.max(0, state.edgeWarn - dt);

  const turn = clamp(input.turn, -1, 1);
  const climb = clamp(input.climb, -1, 1);
  state.yawRate += (turn * RULES.turnRate - state.yawRate) * Math.min(1, dt * 6.5);
  state.climbVel += (climb * RULES.climbRate - state.climbVel) * Math.min(1, dt * 6.5);

  if (!input.boost) state.boostDepleted = false;
  const wantsBoost = input.boost && !state.boostDepleted && state.boost > 0.5;
  if (wantsBoost) {
    state.boost = Math.max(0, state.boost - RULES.boostDrain * dt);
    if (state.boost <= 0.5) {
      state.boost = 0;
      state.boostDepleted = true;
      if (state.boostWarnCooldown <= 0) {
        state.boostWarnCooldown = 2.5;
        events.push({ type: 'warning', text: 'BOOST EMPTY - RELEASE TO RECHARGE' });
      }
    }
  } else {
    state.boost = Math.min(100, state.boost + RULES.boostRegen * dt);
  }
  state.boosting = wantsBoost && state.boost > 0;
  const targetSpeed = state.boosting ? RULES.boostSpeed : RULES.baseSpeed;
  state.speed += (targetSpeed - state.speed) * Math.min(1, dt * (state.boosting ? 3.8 : 2.8));

  state.yaw += state.yawRate * dt;
  const fx = -Math.sin(state.yaw);
  const fz = -Math.cos(state.yaw);
  state.x += fx * state.speed * dt;
  state.z += fz * state.speed * dt;
  state.y += state.climbVel * dt;

  let hitApplied = false;
  const contact = (what: string): void => {
    if (state.mode !== 'flying' || hitApplied) return;
    if (state.hitCooldown <= 0) {
      hitApplied = true;
      applyHit(state, what, state.x, state.y, state.z, events);
    }
  };

  // Two passes settle corners where a deck and a container or leg meet.
  for (let pass = 0; pass < 2; pass++) {
    for (const b of BOXES) {
      if (resolveBox(state, b, RULES.playerRadius)) contact(b.name);
    }
    for (const b of BUOYS) {
      if (resolveCylinder(state, buoyX(b, state.elapsed), b.z, BUOY_RADIUS, BUOY_TOP, RULES.playerRadius)) {
        contact('BUOY');
      }
    }
    for (const m of MARKERS) {
      if (resolveCylinder(state, m.x, m.z, MARKER_RADIUS, m.height, RULES.playerRadius)) contact('MARKER');
    }
    if (state.mode !== 'flying') break;
  }

  // Soft fairway boundary. It never damages the hull, but gently turns a pinned
  // pilot back toward open water so auto-cruise cannot hold them against a wall.
  state.edgeMessage = null;
  let edge = false;
  if (state.x < limits.minX) {
    state.x = limits.minX;
    edge = true;
    state.edgeMessage = 'left';
    if (fx < -0.15) state.yaw -= dt * 1.5;
  } else if (state.x > limits.maxX) {
    state.x = limits.maxX;
    edge = true;
    state.edgeMessage = 'right';
    if (fx > 0.15) state.yaw += dt * 1.5;
  }
  if (state.y < limits.minY) {
    state.y = limits.minY;
    edge = true;
    if (state.edgeMessage === null) state.edgeMessage = 'near';
  } else if (state.y > limits.maxY) {
    state.y = limits.maxY;
    edge = true;
    if (state.edgeMessage === null) state.edgeMessage = 'near';
  }
  if (state.z < limits.minZ) {
    state.z = limits.minZ;
    edge = true;
    state.edgeMessage = state.edgeMessage ?? 'far';
    if (fz < -0.15) state.yaw -= dt * 1.5;
  } else if (state.z > limits.maxZ) {
    state.z = limits.maxZ;
    edge = true;
    state.edgeMessage = state.edgeMessage ?? 'far';
    if (fz > 0.15) state.yaw += dt * 1.5;
  }
  if (edge) {
    let notify = false;
    if (state.edgeWarn <= 0 && state.edgeCool <= 0) {
      state.edgeCool = 1.8;
      notify = true;
    }
    state.edgeWarn = 0.5;
    if (notify) events.push({ type: 'warning', text: 'FAIRWAY LIMIT - TURN BACK TO THE LIGHTS' });
  }

  if (state.mode !== 'flying') return events;

  // Collect any reachable beacon in this step.
  for (let i = 0; i < BEACONS.length; i++) {
    if (state.collected[i]) continue;
    const b = BEACONS[i];
    const dx = b.x - state.x;
    const dy = b.y - state.y;
    const dz = b.z - state.z;
    if (dx * dx + dy * dy + dz * dz <= RULES.beaconReach * RULES.beaconReach) {
      state.collected[i] = true;
      state.count++;
      state.boost = Math.min(100, state.boost + RULES.beaconBoost);
      state.boostDepleted = false;
      events.push({ type: 'collect', index: i, count: state.count, x: b.x, y: b.y, z: b.z });
    }
  }
  if (state.count >= BEACONS.length) {
    state.mode = 'won';
    events.push({ type: 'win', timeLeft: state.timeLeft, hull: state.hull, hits: state.hits });
    return events;
  }

  const before = state.timeLeft;
  state.timeLeft = Math.max(0, state.timeLeft - dt);
  if (before > 10 && state.timeLeft <= 10) events.push({ type: 'warning', text: 'TEN SECONDS - FIND THE LAST BEACONS' });
  if (state.timeLeft <= 0) {
    state.mode = 'lost';
    state.loseReason = 'time';
    events.push({ type: 'lose', reason: 'time', count: state.count, timeLeft: 0, hits: state.hits });
  }
  return events;
}
