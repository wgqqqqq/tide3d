// Compare RGB contributions and ordering against r188 using the same scene.
import assert from 'node:assert/strict';
import { compareSurfaces } from './surface-comparison.mjs';

// Both shells cover 200 x 200 pixels. The pane covers 500 x 150.
// Tilting it projects 400 columns, of which 140 fail the depth test.
const areas = {
  single: 80000,
  singleNoWrite: 80000,
  order: 20000,
  pane: 75000,
  paneNear: 75000,
  paneFirst: 75000,
  paneGroup: 75000,
  paneTilt: 39000,
};

await compareSurfaces({
  name: 'transparent-faces',
  edits: Object.keys(areas),
  expected: {},
  async check({ changes, comparisons }, compare) {
    for (const [host, modes] of Object.entries(changes)) {
      for (const [edit, diff] of Object.entries(modes)) {
        assert.ok(
          Math.abs(diff.pixelsOver2 - areas[edit]) < 100,
          host + ' ' + edit + ' ' + JSON.stringify(diff),
        );
      }
      const depth = await compare(host, 'single', 'singleNoWrite');
      assert.ok(depth.pixelsOver2 > 79000, host + ' missing depth-write response');
      // Crossing the stripe only changes its overlap with the pane. Moving
      // the whole group last should override the opposite child renderOrder.
      for (const [a, b, pixels] of [
        ['pane', 'paneNear', 25000],
        ['pane', 'paneFirst', 60000],
        ['paneNear', 'paneGroup', 0],
      ]) {
        const diff = await compare(host, a, b);
        assert.ok(
          Math.abs(diff.pixelsOver2 - pixels) < 100,
          host + ' ' + a + ' / ' + b + ' ' + JSON.stringify(diff),
        );
      }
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
