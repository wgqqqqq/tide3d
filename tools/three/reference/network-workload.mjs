import { NetworkFlow, RoadNetwork } from '../../../packages/engine/network.js';

export function workload() {
  const roads = RoadNetwork.grid(32, 32);
  const cuts = roads.edges.flatMap(([a, b], i) => (a % 32 === 15 && b === a + 1 ? [i] : []));
  const agents = Array.from({ length: 1000 }, (_, i) => {
    const row = Math.floor(i / 32) * 32;
    const from = row + (i % 32);
    const east = i % 32 < 16;
    return {
      id: 'unit-' + i,
      from,
      to: from + (east ? 1 : -1),
      goal: row + (east ? 31 : 0),
      speed: 14 + (i % 4),
    };
  });
  const near = { minX: -65, maxX: 65, minZ: -65, maxZ: 65 };
  const away = { minX: 800, maxX: 900, minZ: 800, maxZ: 900 };
  return { roads, agents, near, away, cuts };
}

export function simulate(tiered, project) {
  const { roads, agents, near, away, cuts } = workload();
  const frames = [];
  let flow = new NetworkFlow(roads, { agents, view: tiered ? near : undefined });
  try {
    for (const [tick, closed, bounds] of [
      [90, -1, near],
      [210, cuts.slice(1), near],
      [490, cuts, away],
      [610, cuts, away],
      [900, -1, near],
      [1800, -1, near],
    ]) {
      const view = tiered ? bounds : undefined;
      while (flow.stats.tick < tick)
        flow.advance(Math.min(120, tick - flow.stats.tick), closed, view);
      const save = flow.snapshot();
      const { x, z } = flow.get('unit-10');
      frames.push({
        ...flow.stats,
        cruising: flow.cruising,
        trackedCm: [Math.round(x * 100), Math.round(z * 100)],
        save,
      });
      if (tiered && tick === 490) {
        flow.dispose();
        agents.reverse();
        flow = new NetworkFlow(roads, { agents, view }, save);
        if (flow.snapshot() !== save) throw Error('Reordered restart changed authoritative state');
      }
    }
    flow.observe();
    if (new Set(flow.agents.map((a) => a.key)).size !== agents.length)
      throw Error('Agents missing after reopening');
    project?.(flow);
    return { nodes: roads.nodes.length, edges: roads.edges.length, cuts: cuts.length, frames };
  } finally {
    flow.dispose();
    roads.dispose();
  }
}
