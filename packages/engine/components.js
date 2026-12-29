// Optional Level bindings. The host knows only lifecycle, observation and
// checkpoint hooks. Importing a component never registers it globally.
import { levelHost, inspectGroup, sceneScope } from './levels.js';
import { buildSite } from './building.js';
import { Party } from './party.js';
import { RPG } from './rpg.js';
import { Trade } from './trade.js';
import { Logistics } from './logistics.js';
import { Settlement } from './settlement.js';
import { WorldClock, Escort } from './world.js';
import { ThirdPersonController } from './third-person.js';
import { Combat } from './combat.js';

function simulation(level, id, model, { key, group, enabled, observe, error }) {
  level.persist(key + ':' + id, {
    save: () => model.snapshot(),
    restore: (state) => {
      try {
        model.restore(state);
      } catch (cause) {
        if (!error) throw cause;
        throw Object.assign(new Error('Cannot restore ' + key + ' ' + id, { cause }), {
          code: error,
        });
      }
    },
  });
  level[inspectGroup](group, id, observe);
  level.onTick(() => {
    if (!enabled || enabled()) model.step();
  });
  return model;
}

function supply(level, id, options, Type, key, group) {
  level[levelHost](id);
  const model = level.own(new Type(options));
  return simulation(level, id, model, { key, group, observe: () => model.stats });
}

export function addTrade(level, id, options) {
  return supply(level, id, options, Trade, 'trade', 'trade');
}
export function addLogistics(level, id, options) {
  return supply(level, id, options, Logistics, 'logistics', 'logistics');
}
export function addSettlement(level, id, options) {
  return supply(level, id, options, Settlement, 'settlement', 'settlements');
}
export function addBuildSite(level, id, options) {
  level[levelHost](id);
  return buildSite(level, () => level[sceneScope](), id, options);
}
export function addParty(level, id, options) {
  level[levelHost](id);
  const party = new Party(level, id, options);
  level[inspectGroup]('parties', id, () => party.snapshot());
  return party;
}
export function addRPG(level, id, options, { enabled = () => true } = {}) {
  level[levelHost](id);
  if (typeof enabled !== 'function') throw TypeError('Expected an RPG enabled callback');
  const rpg = new RPG(options);
  return simulation(level, id, rpg, {
    key: 'rpg',
    group: 'campaigns',
    enabled,
    observe: () => rpg.snapshot(),
    error: 'TIDE_RPG_SAVE',
  });
}
export function addClock(level, id, { enabled = () => true, ...options } = {}) {
  level[levelHost](id);
  if (typeof enabled !== 'function') throw TypeError('Expected a clock enabled callback');
  const clock = new WorldClock(options);
  return simulation(level, id, clock, {
    key: 'clock',
    group: 'clocks',
    enabled,
    observe: () => clock.snapshot(),
    error: 'TIDE_WORLD_SAVE',
  });
}
export function addEscort(level, id, object, options) {
  level[levelHost](id);
  const escort = new Escort(level, id, object, options);
  level[inspectGroup]('escorts', id, () => escort.snapshot());
  return escort;
}
export function addCombat(level, options) {
  level[levelHost]();
  return level.own(new Combat(options));
}
export function addThirdPerson(level, body, options) {
  return level.own(new ThirdPersonController(level[levelHost](), body, options));
}
