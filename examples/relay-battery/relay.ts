import type { GroundPoint, Level, Placement } from '@tide3d/engine';
import type { Object3D } from '@tide3d/three';

type Repair = 'idle' | 'reserved' | 'complete';

export function relayBattery(level: Level, model: Object3D) {
  const bag = level.rpg('pack', {
    items: { battery: {} },
    drops: { starter: { items: { battery: 1 } } },
  });
  bag.loot('starter'); // One grant, including across loads.

  const site = level.buildSite('tower', {
    pieces: { relay: { model, size: [1, 1, 1] } },
    persist: true,
    blocked: () => bag.count('battery') === 0,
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
      const result = site.preview('relay', at);
      // This site only uses blocked for battery shortages.
      return result.reason === 'blocked' ? { ...result, reason: 'resources' } : result;
    },
    build(at: GroundPoint) {
      const relay = site.place('relay', at); // Recheck before charging.
      if (!relay) return;
      if (bag.use('battery')) return relay.id;
      site.remove(relay.id);
    },
    dismantle(id: string) {
      if (!site.remove(id)) return false;
      site.hide();
      return bag.give('battery');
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
