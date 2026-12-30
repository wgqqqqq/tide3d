// TransformBatch records immutable input rows on bind. Concatenate once on
// membership changes, then pass only the common parent and clock to Rust.
export function mergeTransforms(members) {
  const first = members[0];
  let count = 0,
    size = 1;
  for (const item of members) {
    if (item.world !== first.world || item.program !== first.program)
      throw Error('Tide3D: incompatible transform streams');
    count += item.count;
    size += item.data.length - 1;
  }
  const data = new Float64Array(size);
  data[0] = count;
  let offset = 1;
  for (const item of members) {
    data.set(item.data.subarray(1), offset);
    offset += item.data.length - 1;
  }
  return { ...first, data, count, members };
}

// Same capacity as a single program on the Rust side.
mergeTransforms.maxCount = 1_000_000;
