// Installed only by the measurement build, after the ordinary Game.start().
// The real host owns RAF, rendering, elapsed time and the six-step catch-up cap.
import { events } from './mission.mjs';

const loop = 1591;
export const progressKey = 'harbor.measure.v1';

export function drive(game) {
  const input = game.input;
  const clock = globalThis.__native.clock;
  const storage = globalThis.__tideStorage;
  const started = Date.now();
  const start = clock();
  const rounds = [],
    samples = [];
  let next = 0,
    lastSample = -10000,
    order,
    before;
  const read = () => game.levels.gameplay().components.harbor;
  const require = (ok, why) => {
    if (!ok) throw Error('Failed harbor trial at ' + game.tick + ': ' + why);
  };
  // Clear only this dedicated application's progress. The first real step is
  // an ordinary restart, even if the last run stopped during the save.
  input.set('restart', true);
  game.afterStep(({ tick }) => {
    const step = (tick - 1) % loop;
    if (step === 0) {
      next = 0;
      input.set('restart', false);
    }
    while (next < events.length && events[next].tick === step + 1) {
      const { action, pressed } = events[next++];
      input.set(action, pressed);
    }
    if (step === 120) {
      const h = read();
      require(h.closed.length === 5 &&
        h.visibleGates.length === 5 &&
        h.liveRoute.blocked, 'five gates');
    }
    if (step === 240) {
      const h = read();
      order = h.manifest.key;
      before = h.liveRoute.etaSec;
      require(order === 'veh-0259' && !h.manifest.isOilTanker, 'ray selection');
    }
    if (step === 245) {
      const h = read();
      require(h.closed[0] === 22 &&
        h.liveRoute.etaSec > before &&
        h.liveRoute.routeNodes.join('-') === '7-6-1-2', 'reroute');
    }
    if (step === 735 || step === 815) {
      const h = read();
      require(h.camera.view === (step === 735 ? 'STREET' : 'QUAY') &&
        h.pedestrians.drawn === 9520, 'view');
    }
    if (step === 1350) {
      const h = read();
      require(h.stock === 1 && h.state.ignited === 0 && h.distanceToLight > 22, 'remote light');
    }
    if (step === 1590) {
      const h = read();
      const r = {
        tick,
        key: h.manifest.key,
        arrival: h.orderStatus.arrivedTick,
        stock: h.orderStatus.destinationStock,
        oil: h.arrival,
        repelled: h.state.repelled,
        result: h.result,
        moving: h.pedestrians.moving,
        trips: h.pedestrians.trips,
        lamps: h.landmarks.resident,
        buildings: h.city.residentBuildings,
        sound: h.sounds.counts,
        wallMs: clock() - start,
      };
      require(h.tick === 1590 &&
        h.result === 'won' &&
        h.totalAgents === 10000 &&
        h.violations === 0 &&
        h.manifest.key === order &&
        r.arrival === 1505 &&
        r.stock === 64 &&
        r.oil === 1311 &&
        r.repelled === 1 &&
        r.moving > 0 &&
        r.trips > 0 &&
        h.landmarks.lantern &&
        !h.landmarks.error &&
        !h.city.failures.length &&
        h.city.cleanupErrors === 0 &&
        !h.landmarks.stream.failures.length &&
        h.landmarks.stream.cleanupErrors === 0 &&
        !game.diagnostics.length, 'delivery or rendering');
      rounds.push(r);
      // No idle end screen. The next fixed step starts the next shift.
      input.set('restart', true);
    }
    if (tick % 30 !== 0 && step !== 1590) return;
    const wallMs = clock() - start;
    if (wallMs - lastSample < 10000 && step !== 1590) return;
    lastSample = wallMs;
    const h = read();
    require(h.tick === step && h.totalAgents === 10000 && h.violations === 0, 'stale world');
    samples.push({
      tick,
      step,
      wallMs,
      hostMs: performance.now(),
      trips: h.pedestrians.trips,
      moving: h.pedestrians.moving,
      worldSize: globalThis.__harborSize,
    });
    storage.setItem(progressKey, JSON.stringify({ schema: 1, started, rounds, samples }));
    // Keep the recorder bounded even if the phone is left open after the test.
    if (wallMs - samples[0].wallMs >= 1215000) game.stop();
  });
}
