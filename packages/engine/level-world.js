// A single level component owns a versioned set of opaque simulation
// checkpoints. System constructors, not this adapter, interpret their bytes.
import { copyState } from './progress.js';
import { syncAsset } from './resource.js';

function record(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}

function hasFields(row, names) {
  return (
    record(row) &&
    Object.keys(row).length === names.length &&
    names.every((name) => Object.hasOwn(row, name))
  );
}

function checkpoint(value, name) {
  if (typeof value !== 'string' || !value)
    throw TypeError('Expected a non-empty world checkpoint for ' + name);
  return value;
}

export function mountWorld(scope, { version, state, systems, validate }) {
  if (!Number.isSafeInteger(version) || version < 1 || !record(state) || !record(systems))
    throw TypeError('Expected a positive world version, initial state and system factories');
  if (validate !== undefined && typeof validate !== 'function')
    throw TypeError('Expected a synchronous world validator');
  const fields = Object.keys(state);
  const entries = Object.entries(systems);
  const names = entries.map(([name]) => name);
  for (const [name, create] of entries) {
    if (!name || name !== name.trim() || typeof create !== 'function')
      throw TypeError('Expected a named world factory');
  }
  const check = (world) => {
    if (!world || !hasFields(world.state, fields))
      throw TypeError('Invalid world state for ' + scope.id);
    if (syncAsset(validate?.(world)) === false)
      throw Error('World validation failed for ' + scope.id);
  };

  // Registration restores synchronously before constructing any simulation.
  // Capture only the live systems afterwards. No cached second copy of the
  // last saved payload is needed while the level keeps running.
  let saved, world;
  scope.persist({
    restore(row) {
      if (
        !hasFields(row, ['version', 'state', 'systems']) ||
        row.version !== version ||
        !hasFields(row.state, fields) ||
        !hasFields(row.systems, names)
      )
        throw TypeError('Incompatible world checkpoint for ' + scope.id);
      for (const name of names) checkpoint(row.systems[name], name);
      saved = row;
    },
    save() {
      check(world);
      const values = names.map((name) => [
        name,
        checkpoint(syncAsset(world.systems[name].snapshot()), name),
      ]);
      return { version, state: world.state, systems: Object.fromEntries(values) };
    },
  });

  const current = saved ? saved.state : copyState(state);
  // level.use unwinds constructed owners on *any* later failure, including
  // invalid native checkpoints and cross-system invariants.
  const owners = entries.map(([name, create]) => {
    const owner = scope.own(syncAsset(create(saved?.systems[name])));
    if (typeof owner.snapshot !== 'function') throw TypeError('Missing snapshot() on ' + name);
    return [name, owner];
  });
  saved = undefined;
  world = Object.freeze({ state: current, systems: Object.freeze(Object.fromEntries(owners)) });
  check(world);
  return world;
}
