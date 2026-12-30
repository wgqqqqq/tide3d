import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attachDiagnostics, diagnosticPanel } from './diagnostics-panel.mjs';

test('join only comparable diagnostic builds and keep missing GPU times visible', () => {
  const report = { meta: { tide: 'new', width: 1920, height: 1080, chrome: '9', adapter: 'M4' } };
  const meta = {
    revision: 'new',
    width: 1920,
    height: 1080,
    chrome: '9',
    previous: null,
    frames: 72,
    rounds: 2,
  };
  const item = {
    host: 'native',
    mode: 'control',
    depth: 1,
    instanceBytes: 340000,
    draws: 11,
    triangles: 30000,
    gpuMs: null,
    submitMs: 1.44,
    waitMs: 2.3,
    fps: 222,
  };
  const study = {
    meta,
    rows: [item, { ...item, mode: 'ordered', draws: 50 }, { ...item, depth: 2, completeMs: null }],
  };
  const host = {
    steppedFrames: 540,
    frames: 540,
    completedFps: 59.2,
    logicMs: { median: 1 },
    fullMs: { p95: 8 },
    longIntervals: 3,
  };
  const beacon = {
    rev: 'new',
    ok: true,
    system: { cpu: 'M4' },
    ticks: 540,
    resolution: [640, 400],
    hosts: { web: { ...host, browser: '9' }, macos: host },
    tickHz: 60,
    longThresholdMs: 25,
  };
  assert.equal(diagnosticPanel(report), '');
  assert.throws(() =>
    attachDiagnostics(report, { study: { ...study, meta: { ...meta, revision: 'old' } } }),
  );
  assert.throws(() => attachDiagnostics(report, { beacon: { ...beacon, ticks: 541 } }));
  attachDiagnostics(report, { study, beacon });
  const html = diagnosticPanel(report);
  assert.match(html, /50 → 11/);
  assert.match(html, /未采到/);
  assert.throws(() =>
    attachDiagnostics(report, { beacon, repeat: { ...beacon, inputHash: 'other' } }),
  );
  attachDiagnostics(report, { beacon, repeat: beacon });
  assert.match(diagnosticPanel(report), /59.2 \/ 59.2 FPS/);
  assert.match(html, /各 540 帧/);
  assert.doesNotMatch(html, /undefined|NaN/);
});
