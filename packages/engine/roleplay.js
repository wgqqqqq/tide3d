// Gameplay presets depend only on Level's public lifecycle API. Their familiar
// level.npc/party/rpg shortcuts keep existing saves and TS programs working.
import { Party } from './party.js';
import { RPG } from './rpg.js';
import { NPC } from './npc.js';

export function addNPC(level, id, object, options) {
  return new NPC(level, id, object, options);
}

export function addParty(level, id, options) {
  return new Party(level, id, options);
}

export function addCampaign(level, id, options, { enabled = () => true } = {}) {
  if (typeof enabled !== 'function') throw TypeError('Expected an RPG enabled callback');
  const rpg = new RPG(options);
  level.persist('rpg:' + id, {
    save: () => rpg.snapshot(),
    restore: (state) => {
      try {
        rpg.restore(state);
      } catch (cause) {
        throw Object.assign(new Error('Cannot restore RPG ' + id, { cause }), {
          code: 'TIDE_RPG_SAVE',
        });
      }
    },
  });
  level.onTick(() => {
    if (enabled()) rpg.step();
  });
  return rpg;
}
