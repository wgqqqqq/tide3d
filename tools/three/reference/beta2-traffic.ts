// Fixed-step road probe. No rendering, walkers, input or game-over clock.
// Run both controls on the exact same dispatch plan for each population.
import { Game, levels } from '@tide3d/engine';
import { PerspectiveCamera, Scene } from '@tide3d/three';
import {
  BLOCK_SIZE,
  MAIN_BRIDGE_EDGE,
  VEHICLE_GAP,
  buildHarborRoads,
  buildVehiclePlans,
  createHarborDelivery,
  createHarborVehicles,
} from '../../../examples/tide-harbor/world';
import { waitCycles } from './harbor/gridlock';

const game = new Game({ scene: new Scene(), camera: new PerspectiveCamera(), systems: [levels] });
game.levels.add('traffic', (level) => {
  const roads = level.own(buildHarborRoads());
  for (const count of [480, 640, 1200, 2000]) {
    const plans = buildVehiclePlans(roads, count);
    const byKey = new Map(plans.map((p) => [p.key, p]));
    for (const detour of [false, true]) {
      const flow = level.own(createHarborVehicles(roads, plans));
      const cargo = level.own(createHarborDelivery(roads, plans));
      let receipts = 0,
        lastReceipt = 0,
        allStopped = 0,
        longestStop = 0;
      let waiting = 0,
        minimumMoving = count,
        lastTrip = 0;
      const startOfTail = new Map<string, [number, number, number]>();
      const inspectQueues = () =>
        waitCycles(
          flow.agents,
          byKey,
          roads,
          detour ? MAIN_BRIDGE_EDGE : -1,
          BLOCK_SIZE,
          VEHICLE_GAP,
        );
      let firstCycleSample: number | null = null;
      let trappedAt9000: string[] = [];
      level.onTick(() => {
        const prev = flow.stats;
        const s = flow.step(detour && prev.tick >= 39 ? MAIN_BRIDGE_EDGE : -1, undefined, null);
        const credited = cargo.observeNetwork(flow);
        receipts += credited;
        if (credited) lastReceipt = s.tick;
        if (s.delivered > prev.delivered) lastTrip = s.tick;
        waiting += s.waiting;
        minimumMoving = Math.min(minimumMoving, s.moving!);
        allStopped = s.moving === 0 ? allStopped + 1 : 0;
        longestStop = Math.max(longestStop, allStopped);
        if (s.tick === 9000) {
          for (const p of flow.agents) startOfTail.set(p.key!, [p.x, p.z, p.trips]);
          trappedAt9000 = inspectQueues().members;
        }
        if (firstCycleSample === null && s.tick % 300 === 0 && inspectQueues().cycles.length) {
          firstCycleSample = s.tick;
        }
      });
      level.inspect((detour ? 'detour' : 'direct') + count, () => {
        cargo.assertAt(flow.stats.tick);
        const stationary = flow.agents.filter((p) => {
          const pos = startOfTail.get(p.key!);
          return pos && p.x === pos[0] && p.z === pos[1] && p.trips === pos[2];
        });
        const unchanged = new Set(stationary.map((p) => p.key!));
        const { cycles, members, lanes } = inspectQueues();
        const stuck = new Set(members);
        return {
          count,
          detour,
          gap: VEHICLE_GAP,
          lanes: roads.edges.length * 2,
          occupancy: (count * VEHICLE_GAP) / (BLOCK_SIZE * roads.edges.length * 2),
          waitingAgentTicks: waiting,
          minimumMoving,
          longestStop,
          stalled: stationary.length,
          firstCycleSample,
          gridlock: {
            cycles,
            lanes,
            affected: members.length,
            affectedAt9000: trappedAt9000.length,
            unchangedSince9000: trappedAt9000.filter((key) => unchanged.has(key) && stuck.has(key))
              .length,
          },
          receipts,
          lastReceipt,
          lastTrip,
          oil: cargo.arrival(plans[0].orderId) ?? null,
          tick: flow.stats.tick,
          trips: flow.stats.delivered,
          violations: flow.stats.violations,
        };
      });
    }
  }
});
game.levels.go('traffic');
game.start();
