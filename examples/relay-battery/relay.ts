import type { GroundPoint, Level } from '@tide3d/engine';
import { addRPG, addBuildSite, type Placement } from '@tide3d/engine/kits';
import type { Object3D } from '@tide3d/three';

type Repair = 'idle' | 'reserved' | 'complete';

export function relayBattery(level: Level<'physics'>, model: Object3D) {
  const bag = addRPG(level, 'pack', {
    items: { battery: {} },
    drops: { starter: { items: { battery: 1 } } },
  });
  bag.loot('starter'); // One grant, including across loads.

  const site = addBuildSite(level, 'tower', {
    inventory: bag.inventory,
    pieces: { relay: { model, size: [1, 1, 1], cost: { battery: 1 } } },
    persist: true,
  });
  let repair: Repair = 'idle';
  level.persist<Repair>('repair', {
    save: () => repair,
    restore: (saved) => { repair = saved; },
  });

  return {
    get available() { return bag.count('battery'); },
    get repair() { return repair; },
    get relays() { return site.buildings; },
    preview(at: GroundPoint): Placement {
      return site.preview('relay', at);
    },
    build(at: GroundPoint) {
      return site.place('relay', at)?.id;
    },
    dismantle(id: string) {
      if (!site.remove(id, { refund: true })) return false;
      site.hide();
      return true;
    },
    reserve() {
      if (repair !== 'idle' || !bag.use('battery')) return false;
      repair = 'reserved';
      site.hide();
      return true;
    },
    cancel() {
      if (repair !== 'reserved') return false;
      repair = 'idle';
      site.hide();
      return bag.give('battery');
    },
    finish() {
      if (repair !== 'reserved') return false;
      repair = 'complete';
      return true;
    },
  };
}
