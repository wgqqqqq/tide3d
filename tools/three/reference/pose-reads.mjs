// Verify that rendering the live game never pulls a public pose back into
// QuickJS. The game and explicit inspection may legitimately read transforms.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bundleGame } from '../native/game-bundle.mjs';
import { run, engineId } from '../../agent/host.mjs';
import { hash } from '../../agent/archive.mjs';

const { bundle, buildId } = await bundleGame('tools/three/reference/orbit-execution.js', {
  before: ['tools/agent/seed.js', 'tools/agent/state-tape.js'],
  after: ['tools/three/reference/orbit-observe.js', 'tools/agent/abc.js'],
});
const input = await readFile('examples/orbit-foundry/repair.json');
const frames = 482;
const { profile, diagnostics, png } = await run({
  bundle, host: 'macos', frames, ticks: frames, seed: 42, events: JSON.parse(input).events,
  behavior: true, details: true, headless: false, capture: true, maxInFlight: 3,
});
assert.deepEqual(diagnostics, []);
assert.equal(profile.backend, 'Metal');
assert.equal(profile.gameplay.components.orbit.phase, 'won');
const { byPhase, poseReads, directPoses } = profile.behavior;
assert(directPoses > 0);
assert.equal(byPhase.snapshot.reads, directPoses);
assert.equal(byPhase.step.calls, frames);
assert(byPhase.step.reads > 0 && byPhase.step.reads <= frames);
assert.deepEqual(byPhase.render, { calls: frames, reads: 0 });
assert.equal(byPhase.snapshot.reads + byPhase.step.reads, poseReads);
assert(profile.byPass.every(passes => passes[0].poseResolved === directPoses));
console.log(JSON.stringify({
  engineId: engineId(), buildId, input: hash(input), finalPng: hash(png), frames, directPoses,
  poseReads, byPhase,
}, null, 2));
