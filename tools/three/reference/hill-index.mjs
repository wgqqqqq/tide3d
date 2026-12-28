// Local benchmark adapter for the pinned terrain input. Keep the original
// projection and all game-specific height, slope and shading calculations.
export function connectHillIndex(original, samples, project, PointIndex2D, report) {
  const ids = samples.slice();
  // Match the public result order of the upstream 32 m grid, including ties.
  // Sorting the copy keeps all sample identities and the spline intact.
  const cell = (value) => Math.floor(value / 32);
  ids.sort((a, b) => cell(a.x) - cell(b.x) || cell(a.z) - cell(b.z));
  const points = new Float64Array(2 * ids.length);
  for (let i = 0; i < ids.length; i++) {
    points[2 * i] = ids[i].x;
    points[2 * i + 1] = ids[i].z;
  }
  const index = new PointIndex2D(points);
  const verify = report.mode === 'verify';
  if (!index.isNative) {
    if (verify) throw new Error('Missing native point index');
    report.path = 'fallback';
    return original;
  }
  report.path = 'rust';
  function check(a, b) {
    report.checkedHits++;
    if (a.sample !== b.sample || a.dist !== b.dist || a.lat !== b.lat) {
      report.mismatches++;
      throw new Error('Terrain sample order or projection changed');
    }
  }
  return {
    bounds: original.bounds,
    nearest(x, z) {
      const result = project(ids[index.nearest(x, z)], x, z);
      report.nearest++;
      if (verify) {
        check(result, original.nearest(x, z));
        report.checkedQueries++;
      }
      return result;
    },
    query(x, z, radius) {
      const hits = index.within(x, z, radius);
      const result = new Array(hits.length);
      for (let i = 0; i < hits.length; i++) result[i] = project(ids[hits[i]], x, z);
      report.radius++;
      report.candidates += hits.length;
      if (verify) {
        const reference = original.query(x, z, radius);
        if (result.length !== reference.length) {
          report.mismatches++;
          throw new Error('Terrain radius query count changed');
        }
        for (let i = 0; i < hits.length; i++) check(result[i], reference[i]);
        report.checkedQueries++;
      }
      return result;
    },
  };
}
