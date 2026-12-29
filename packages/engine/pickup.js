// Consumption belongs to this opt-in interaction, not to physics. Destroy
// before notifying so a second actor in the same batch cannot collect twice.
export function addPickup(owner, object, { onCollect, ...shape } = {}) {
  if (onCollect !== undefined && typeof onCollect !== 'function')
    throw TypeError('Expected an onCollect callback');
  const options = {
    ...shape,
    type: 'sensor',
    onEnter(actor) {
      item.destroy();
      object.visible = false;
      onCollect?.(item, actor);
    },
  };
  const item = owner.physics ? owner.physics.attach(object, options) : owner.body(object, options);
  return item;
}
