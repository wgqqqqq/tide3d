// Run after building the SDK and the release tide-js host.
import assert from 'node:assert/strict';
import { compareSurfaces } from './surface-comparison.mjs';

await compareSurfaces({
  name: 'physical-maps',
  edits: ['scalar', 'clearcoat', 'sheen', 'film', 'rotation'],
  expected: { physicalApproximations: 1 },
  check({ changes, comparisons }) {
    for (const [host, modes] of Object.entries(changes)) {
      for (const [edit, diff] of Object.entries(modes)) {
        const tag = host + ' ' + edit + ': ' + JSON.stringify(diff);
        if (edit === 'scalar') {
          assert.ok(diff.mae < 0.25 && diff.pctOver16 < 0.1, tag);
          if (host !== 'upstream') assert.ok(diff.mae < 0.05 && diff.pixelsOver2 < 100, tag);
        } else assert.ok(diff.pixelsOver2 > 10000, tag);
      }
    }
    for (const [mode, { web, native, webNative }] of Object.entries(comparisons)) {
      for (const diff of [web, native])
        assert.ok(diff.mae < 1.5, mode + ' differs from three.js: ' + JSON.stringify(diff));
      assert.ok(webNative.mae < 0.25, mode + ' web/native mismatch: ' + JSON.stringify(webNative));
    }
  },
});
