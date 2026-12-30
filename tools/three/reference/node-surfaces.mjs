// Run after building the SDK and the release tide-js host.
import assert from 'node:assert/strict';
import { compareSurfaces } from './surface-comparison.mjs';

await compareSurfaces({
  name: 'node-surfaces',
  edits: ['cast', 'receive', 'environment', 'uniform', 'control', 'lanes', 'reduce'],
  expected: { nodeSurfaceMeshes: 2, nodeProgramMeshes: 2, nodeShaderMeshes: 0 },
  async check({ changes, comparisons }, compare) {
    for (const [host, modes] of Object.entries(changes)) {
      for (const [edit, diff] of Object.entries(modes)) {
        const min = ['cast', 'receive'].includes(edit) ? 8000 : edit === 'control' ? 75000 : 100000;
        assert.ok(
          diff.pixelsOver2 > min,
          host + ' missing pixel response to ' + edit + ': ' + JSON.stringify(diff),
        );
      }
      const off = await compare(host, 'cast', 'receive');
      assert.equal(off.pixelsOver2, 0, host + ' cast/receive switches disagree');
    }
    for (const [mode, diff] of Object.entries(comparisons)) {
      for (const [pair, metrics] of Object.entries(diff)) {
        assert.ok(
          metrics.mae < 1 && metrics.pctOver16 < 1,
          mode + ' ' + pair + ' diverged: ' + JSON.stringify(metrics),
        );
      }
    }
  },
});
