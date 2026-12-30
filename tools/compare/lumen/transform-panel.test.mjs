import assert from 'node:assert/strict';
import test from 'node:test';
import { attachTransforms, transformPanel } from './transform-panel.mjs';

test('require a matched renderer and preserve both wins and losses', () => {
  const config = { width: 1920, height: 1080, adapter: 'GPU', chrome: '123' };
  const report = { meta: { ...config, tide: 'new' } };
  const sample = {
    meta: { ...config, rev: 'new', rounds: 4, frames: 120 },
    rows: ['native', 'web'].flatMap((host) =>
      ['rust', 'js'].map((mode) => ({
        host,
        mode,
        instanceBytes: 340000,
        transferBytes: mode === 'js' ? 323456 : 3456,
        fps: mode === 'js' ? 100 : host === 'native' ? 150 : 92,
      })),
    ),
  };
  assert.equal(transformPanel(report), '');
  for (const key of Object.keys(sample.meta).filter((k) => !['rounds', 'frames'].includes(k)))
    assert.throws(() =>
      attachTransforms(report, { ...sample, meta: { ...sample.meta, [key]: 'old' } }),
    );
  attachTransforms(report, sample);
  const panel = transformPanel(report);
  assert.match(panel, /\+50.0%/);
  assert.match(panel, /-8.0%/);
  sample.rows[1].instanceBytes = 0;
  assert.throws(() => attachTransforms(report, sample));
});
