// A conservative, read-only witness for a circular wait on the uniform harbor
// grid. An idle vehicle, a red signal or a missing route alone is not a cycle.
import type { NetworkAgent, RoadNetwork } from '@tide3d/engine/kits';
import type { VehiclePlan } from '../../../../examples/tide-harbor/world';

const lane = (from: number, to: number) => from + '>' + to;

export function waitCycles(
  agents: readonly NetworkAgent[],
  plans: ReadonlyMap<string, VehiclePlan>,
  roads: Pick<RoadNetwork, 'path'>,
  closed: number,
  length: number,
  gap: number,
) {
  const queues = new Map<string, NetworkAgent[]>();
  for (const p of agents) {
    const id = lane(p.from, p.to);
    const queue = queues.get(id);
    if (queue) queue.push(p);
    else queues.set(id, [p]);
  }
  for (const queue of queues.values()) queue.sort((a, b) => b.progress - a.progress);

  // Network::step_by allows a stationary head to enter only with two gaps of
  // space on its exit lane. Demand a tight queue all the way to that head.
  const links = new Map<string, string>();
  const epsilon = 1e-8;
  for (const [id, queue] of queues) {
    const head = queue[0];
    if (Math.abs(head.progress - (length - gap)) > epsilon) continue;
    if (
      queue.some(
        (p, i) =>
          p.speed > 1e-7 || (i && Math.abs(queue[i - 1].progress - p.progress - gap) > epsilon),
      )
    )
      continue;
    const plan = plans.get(head.key!)!;
    // At a trip endpoint, the crossing already needs a lane for the return.
    const target =
      head.to !== head.goal
        ? head.goal
        : head.to === plan.from
          ? plan.destinationSite.node
          : plan.from;
    const next = roads.path(head.to, target, closed)[1];
    if (next === undefined) continue;
    const exit = lane(head.to, next);
    const tail = queues.get(exit)?.at(-1);
    if (tail && tail.progress < 2 * gap) links.set(id, exit);
  }

  // Each lane head has at most one requested exit. Walk every chain once and
  // retain the feeder queues separately from the closed part of each loop.
  const resolved = new Map<string, boolean>();
  const loops: string[][] = [];
  for (const start of links.keys()) {
    let id = start;
    const seen = new Map<string, number>();
    while (links.has(id) && !resolved.has(id) && !seen.has(id)) {
      seen.set(id, seen.size);
      id = links.get(id)!;
    }
    const found = seen.get(id);
    if (found !== undefined) loops.push([...seen.keys()].slice(found));
    const trapped = found !== undefined || resolved.get(id) === true;
    for (const key of seen.keys()) resolved.set(key, trapped);
  }
  const affected = [...resolved].filter(([, trapped]) => trapped).map(([key]) => key);
  const members = affected.flatMap((key) => queues.get(key)!.map((p) => p.key!));
  const cycles = loops.map((loop) =>
    loop.map((key) => {
      const queue = queues.get(key)!;
      const head = queue[0];
      const tail = queue.at(-1)!;
      return {
        from: head.from,
        to: head.to,
        count: queue.length,
        head: head.key,
        tail: tail.key,
        tailProgress: tail.progress,
      };
    }),
  );
  return { cycles, members, lanes: affected.length };
}
