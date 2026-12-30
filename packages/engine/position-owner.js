// A transform may be read by many systems, but its local position has one
// writer at a time. Owner identity protects a newer binding from stale releases.
const owners = new WeakMap();

export function checkPosition(object, owner) {
  const active = owners.get(object);
  if (active && active !== owner) {
    const error = new Error(
      'TIDE_POSITION_OWNER: ' +
        (object.name || object.uuid) +
        ' already has a position writer. Stop it first or animate a child object.',
    );
    error.code = 'TIDE_POSITION_OWNER';
    throw error;
  }
}

export function claimPosition(object, owner) {
  checkPosition(object, owner);
  owners.set(object, owner);
}

export function ownsPosition(object, owner) {
  return owners.get(object) === owner;
}

export function releasePosition(object, owner) {
  if (owners.get(object) === owner) owners.delete(object);
}
