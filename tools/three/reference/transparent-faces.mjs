// Compare RGB contributions and ordering against r188 using the same scene.
import assert from 'node:assert/strict';
import { compareSurfaces } from './surface-comparison.mjs';

await compareSurfaces({
  name: 'transparent-faces',
  edits: ['single', 'singleNoWrite', 'order'],
  expected: {},
  async check({ changes, comparisons }, compare) {
    for (const [host, modes] of Object.entries(changes)) {
      // Each shell covers 200 x 200 pixels. The stripe intersects a
      // 200 x 50 area of each shell. Check both halves, including the mirror.
      for (const [edit, diff] of Object.entries(modes)) {
        const expected = edit === 'order' ? 20000 : 80000;
        assert.ok(
          Math.abs(diff.pixelsOver2 - expected) < 100,
          host + ' ' + edit + ' ' + JSON.stringify(diff),
        );
      }
      const depth = await compare(host, 'single', 'singleNoWrite');
      assert.ok(depth.pixelsOver2 > 79000, host + ' missing depth-write response');
    }
    for (const [mode, results] of Object.entries(comparisons)) {
      for (const [pair, diff] of Object.entries(results)) {
        assert.ok(
          diff.mae < 1 && diff.pctOver16 < 0.1,
          mode + ' ' + pair + ' ' + JSON.stringify(diff),
        );
      }
    }
  },
});
