// Optional Level bindings. The host knows only lifecycle, observation and
// checkpoint hooks. Importing a component never registers it globally.
import { levelHost, inspectGroup, sceneScope } from './lifecycle.js';
import { buildSite } from './building.js';
import { Party } from './party.js';
import { RPG } from './rpg.js';
import { Trade } from './trade.js';
import { Logistics } from './logistics.js';
import { Settlement } from './settlement.js';
import { WorldClock, Escort } from './world.js';
import { ThirdPersonController } from './third-person.js';
import { Combat } from './combat.js';

function simulation(level, id, create, { key, group, enabled, observe, error }) {
  level[levelHost](id);
  return level.use(key + ':' + id, (scope) => {
    const model = create(scope);
    scope.persist({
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
    scope[inspectGroup](group, id, () => observe(model));
    scope.onTick(() => {
      if (!enabled || enabled()) model.step();
    });
    return model;
  });
}

function supply(level, id, options, Type, key, group) {
  return simulation(level, id, (scope) => scope.own(new Type(options)), {
    key,
    group,
    observe: (model) => model.stats,
  });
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
  return level.use('build:' + id, (scope) =>
    buildSite(level, scope, () => level[sceneScope](), id, options),
  );
}
export function addParty(level, id, options) {
  level[levelHost](id);
  return level.use('party:' + id, (scope) => {
    const party = new Party(scope, id, options);
    scope[inspectGroup]('parties', id, () => party.snapshot());
    return party;
  });
}
export function addRPG(level, id, options, { enabled = () => true } = {}) {
  if (typeof enabled !== 'function') throw TypeError('Expected an RPG enabled callback');
  return simulation(level, id, () => new RPG(options), {
    key: 'rpg',
    group: 'campaigns',
    enabled,
    observe: (rpg) => rpg.snapshot(),
    error: 'TIDE_RPG_SAVE',
  });
}
export function addClock(level, id, { enabled = () => true, ...options } = {}) {
  if (typeof enabled !== 'function') throw TypeError('Expected a clock enabled callback');
  return simulation(level, id, () => new WorldClock(options), {
    key: 'clock',
    group: 'clocks',
    enabled,
    observe: (clock) => clock.snapshot(),
    error: 'TIDE_WORLD_SAVE',
  });
}
export function addEscort(level, id, object, options) {
  level[levelHost](id);
  return level.use('escort:' + id, (scope) => {
    const escort = new Escort(scope, id, object, options);
    scope[inspectGroup]('escorts', id, () => escort.snapshot());
    return escort;
  });
}
export function addCombat(level, options) {
  return level.use(Symbol(), (scope) => scope.own(new Combat(options)));
}
export function addThirdPerson(level, body, options) {
  return level.use(Symbol(), (scope) =>
    scope.own(new ThirdPersonController(level[levelHost](), body, options)),
  );
}
