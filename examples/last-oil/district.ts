/// <reference path="./assets.d.ts" />
import * as T from '@tide3d/three';
import { loadTexture, streamPartition, type Level } from '@tide3d/engine';
import { RoadNetwork, NetworkFlow } from '@tide3d/engine/kits';
import { figure, deck } from '../lantern-harbor/promenade';
import boards from './boards.png';

// The upper market is a connected grid of long aisles. Its clock and the
// workers' identities outlive the borrowed render buffer and the floor texture.
const rows = 20,
  columns = 50;
export function market() {
  const nodes = [],
    edges = [];
  for (let i = 0; i < rows; i++) {
    const index = 2 * i,
      z = -12 - i;
    nodes.push({ x: -24, z }, { x: 24, z });
    edges.push([index, index + 1]);
    if (i) edges.push([index - 2, index], [index - 1, index + 1]);
  }
  return new RoadNetwork({ nodes, edges });
}

export function workers(roads: RoadNetwork, saved?: string) {
  return new NetworkFlow(
    roads,
    {
      gap: 0.31,
      offset: 0.2,
      agents: Array.from({ length: rows * columns }, (_, i) => {
        const row = Math.floor(i / columns),
          slot = i % columns;
        return {
          id: 'porter-' + i,
          from: 2 * row + (slot % 2),
          to: 2 * row + 1 - (slot % 2),
          progress: 0.64 + Math.floor(slot / 2) * 1.9 + (i % 3) * 0.15,
          speed: 0.72 + ((i * 7) % 17) * 0.042,
        };
      }),
    },
    saved,
  );
}

export function district(level: Level, flow: NetworkFlow, bind: boolean) {
  const geometry = level.own(
    figure([
      [0, 0.3, 0, 0.24, 0.59, 0.22, 0x447890],
      [0, 0.71, 0, 0.23, 0.23, 0.23, 0xffce96],
      [0, 0.84, 0, 0.31, 0.1, 0.31, 0xffaf36],
    ]),
  );
  const mesh = level.own(
    new T.InstancedMesh(
      geometry,
      level.own(new T.MeshStandardMaterial({ vertexColors: true })),
      rows * columns,
    ),
  );
  if (bind) flow.bind(mesh);
  else flow.sync(mesh);
  const paint = level.own(new T.MeshStandardMaterial({ color: 0x885343 }));
  const floor = new T.Mesh(level.own(new T.BoxGeometry(50, 0.6, 21)), paint);
  floor.position.set(0, deck - 0.3, -21.5);
  level.add(mesh, floor);
  const grid = level.own(
    streamPartition({
      cellSize: 64,
      origin: [-32, -32],
      near: 0,
      far: 0,
      items: [{ x: 0, z: -21.5 }],
      budgetBytes: 64 * 1024,
      bytes: 64 * 1024,
      load: (_cell, request) => loadTexture(boards, request),
      mount(_cell, texture) {
        paint.map = texture;
        paint.needsUpdate = true;
        return {
          dispose() {
            paint.map = null;
            paint.needsUpdate = true;
          },
        };
      },
    }),
  );
  grid.update([0, 0]);
  return {
    step(x: number) {
      // Wake nearby workers at full fidelity. Draw the entire market in either mode.
      flow.step(-1, { minX: x - 10, maxX: x + 10, minZ: -18, maxZ: 1 }, null);
      if (!bind) flow.sync(mesh);
    },
    inspect() {
      return {
        ...flow.stats,
        cruising: flow.cruising,
        tracked: flow.get('porter-23'),
        floor: grid.stats.loaded,
        failures: grid.stats.failures,
      };
    },
  };
}
