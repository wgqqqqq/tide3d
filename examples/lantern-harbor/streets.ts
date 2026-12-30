import { Delivery, NetworkFlow, RoadNetwork } from '@tide3d/engine/kits';
export function streets() {
  return new RoadNetwork({
    nodes: [
      [-12, 0],
      [-4, 0],
      [4, 0],
      [12, 0],
      [-4, -7],
      [4, -7],
    ].map(([x, z]) => ({ x, z })),
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
      [1, 4],
      [4, 5],
      [5, 2],
    ],
  });
}
export const trucks = ['truck-0', 'truck-1', 'truck-2'];
export function traffic(roads: RoadNetwork, saved?: string, speed = 2.4) {
  return new NetworkFlow(
    roads,
    {
      gap: 2.3,
      offset: 0.615,
      agents: [
        { id: trucks[0], from: 0, to: 1, goal: 3, speed },
        { id: trucks[1], from: 3, to: 2, goal: 0, speed: 2.6 },
        { id: trucks[2], from: 1, to: 2, goal: 3, speed: 3.2 },
      ],
    },
    saved,
  );
}
export function shipment(roads: RoadNetwork, saved?: string) {
  return new Delivery(
    {
      sites: [
        { id: 'west', ...roads.nodes[0], radius: 1.3, stock: 1 },
        { id: 'east', ...roads.nodes[3], radius: 1.3 },
      ],
      orders: [{ id: 'oil', carrier: 'truck-0', from: 'west', to: 'east', quantity: 1 }],
    },
    saved,
  );
}
