// Names belong to the author. Resolve once to the immutable region slots used by
// the Rust and GPU packets. The draw window must never choose a simulation target.
export function indexRegions(regions) {
  if (regions === undefined) return;
  if (!Array.isArray(regions) || regions.length > 100000)
    throw RangeError('Invalid network regions');
  const slots = new Map();
  for (let i = 0; i < regions.length; i++) {
    const { id } = regions[i];
    if (id === undefined) continue;
    if (typeof id !== 'string' || !id.trim() || slots.has(id))
      throw RangeError('Expected unique, nonempty network region IDs');
    slots.set(id, i);
  }
  return slots;
}

export function closureTarget(closure, slots, edgeCount) {
  let region = 0,
    edge = closure;
  if (closure !== null && typeof closure === 'object') {
    region = slots?.get(closure.region);
    if (region === undefined) throw RangeError('Unknown network region');
    edge = closure.edge;
  }
  if (!Number.isInteger(edge) || edge < -1 || edge >= edgeCount)
    throw RangeError('Invalid closed edge');
  return { region: edge === -1 ? 0 : region, edge };
}
