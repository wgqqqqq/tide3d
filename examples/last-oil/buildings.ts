import * as T from '@tide3d/three';
import {
  Models,
  openAssetPack,
  streamPartition,
  type AssetPackModelHandle,
  type Level,
  type PartitionCell,
} from '@tide3d/engine';

export interface BankBuildingSpec {
  readonly id: string;
  readonly cellKey: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotationY?: number;
  readonly model: string;
  readonly sharedTextures: Record<string, string>;
  readonly privateTextures: Record<string, string>;
}

// Declarative external building table. Replacing or adding another bank building
// only requires one entry here plus matching asset-pack.json entries—no platform
// branches, custom streaming scheduler, or engine changes.
export const BANK_BUILDINGS: readonly BankBuildingSpec[] = [
  {
    id: 'west-bank-warehouse',
    cellKey: '-1,0',
    x: -10,
    y: -0.62,
    z: -7.6,
    rotationY: 0.08,
    model: 'west-warehouse',
    sharedTextures: { masonry: 'harbor-masonry' },
    privateTextures: { facade: 'west-facade' },
  },
  {
    id: 'east-bank-depot',
    cellKey: '1,0',
    x: 10.1,
    y: -0.62,
    z: -9.6,
    rotationY: -0.06,
    model: 'east-depot',
    sharedTextures: { masonry: 'harbor-masonry' },
    privateTextures: { facade: 'east-facade' },
  },
];

export function bankBuildings(level: Level) {
  const pack = openAssetPack();
  if (!pack) {
    return {
      active: false,
      replacedCells: new Set<string>(),
      update(_center: number) {
        return false;
      },
      retryFailed() {},
      settled: () => Promise.resolve(),
      inspect: () => null,
    };
  }
  level.own(pack);
  const models = level.own(new Models());
  const mounted = new Map<string, { spec: BankBuildingSpec; handle: AssetPackModelHandle }>();
  const replacedCells = new Set<string>(BANK_BUILDINGS.map((b) => b.cellKey));

  interface LoadedCell {
    handles: AssetPackModelHandle[];
    dispose(): void;
  }

  const stream = level.own(
    streamPartition<BankBuildingSpec, LoadedCell>({
      origin: [-6, -10],
      cellSize: 12,
      near: 1,
      far: 1,
      concurrency: 2,
      budgetBytes: 512 * 1024,
      items: BANK_BUILDINGS,
      bytes: (cell) => cell.items.length * 128 * 1024,
      async load(cell: PartitionCell<BankBuildingSpec>, request) {
        const handles: AssetPackModelHandle[] = [];
        try {
          for (const spec of cell.items) {
            const handle = await pack.loadModel(models, spec.model, {
              sharedTextures: spec.sharedTextures,
              privateTextures: spec.privateTextures,
              request,
            });
            handles.push(handle);
          }
          return {
            handles,
            dispose() {
              for (const handle of handles) handle.dispose();
            },
          };
        } catch (error) {
          for (const h of handles) h.dispose();
          throw error;
        }
      },
      mount(cell, loaded) {
        const group = new T.Group();
        group.name = 'external-bank-' + cell.key;
        for (let i = 0; i < cell.items.length; i++) {
          const spec = cell.items[i];
          const handle = loaded.handles[i];
          handle.scene.position.set(spec.x, spec.y, spec.z);
          if (spec.rotationY) handle.scene.rotation.y = spec.rotationY;
          handle.scene.traverse((node) => {
            if (node instanceof T.Mesh) {
              node.castShadow = true;
              node.receiveShadow = true;
            }
          });
          group.add(handle.scene);
          mounted.set(spec.id, { spec, handle });
        }
        level.root.add(group);
        return {
          dispose() {
            group.removeFromParent();
            for (const spec of cell.items) mounted.delete(spec.id);
          },
        };
      },
    }),
  );

  return {
    active: true,
    replacedCells,
    update(center: number) {
      return stream.update([center, 0]);
    },
    retryFailed() {
      for (const failure of stream.stats.failures) {
        stream.retry(failure.key);
      }
    },
    settled: () => stream.settled(),
    inspect() {
      const resident: Record<
        string,
        {
          cell: string;
          model: string;
          version: string;
          sharedTextureUuids: Readonly<Record<string, string>>;
          sharedTextureVersions: Readonly<Record<string, number>>;
        }
      > = {};
      for (const [id, item] of mounted) {
        resident[id] = {
          cell: item.spec.cellKey,
          model: item.spec.model,
          version: item.handle.version,
          sharedTextureUuids: item.handle.sharedTextureUuids,
          sharedTextureVersions: item.handle.sharedTextureVersions,
        };
      }
      return {
        stream: stream.stats,
        pack: pack.stats(),
        resident,
      };
    },
  };
}
