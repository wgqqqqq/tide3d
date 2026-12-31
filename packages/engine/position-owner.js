// A transform may be read by many systems, but its local position has one
// writer at a time. Owner identity protects a newer binding from stale releases.
const owners = new WeakMap();
// SceneBehavior binds the actual Vector3, while systems claim all three
// components through the Object3D. Keep both packages independently usable.
const claims = Symbol.for('tide3d.numericBindings.v1');

export function checkPosition(object, owner) {
  const active = owners.get(object);
  const fields = globalThis[claims]?.get(object.position);
  const conflict = active
    ? active.owner !== owner || active.position !== object.position
    : fields?.has('x') || fields?.has('y') || fields?.has('z');
  if (conflict) {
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
  const position = object.position;
  if (position) {
    const table = globalThis[claims] ??= new WeakMap();
    let fields = table.get(position);
    if (!fields) table.set(position, (fields = new Set()));
    fields.add('x').add('y').add('z');
  }
  owners.set(object, { owner, position });
}

export function ownsPosition(object, owner) {
  const active = owners.get(object);
  return !!active && active.owner === owner && active.position === object.position;
}

export function releasePosition(object, owner) {
  const active = owners.get(object);
  if (!active || active.owner !== owner) return;
  // Release exactly the vector we claimed, even if an application swapped
  // the property descriptor while this writer was active.
  const { position } = active;
  owners.delete(object);
  const table = globalThis[claims];
  const fields = table?.get(position);
  if (fields) {
    fields.delete('x');
    fields.delete('y');
    fields.delete('z');
    if (!fields.size) table.delete(position);
  }
}
