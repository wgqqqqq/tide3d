// Only the workload definition depends on game rules or object counts.
import assert from 'node:assert/strict';

export const scenes = {
  orbit: {
    entry: 'tools/three/reference/orbit-execution.js',
    input: 'examples/orbit-foundry/repair.json',
    frames: 482, warmup: 30, channels: 23, poses: 8, maxStepReads: 1,
    samples: [1, 100, 161, 201, 250, 300, 410, 470, 482],
    verify: game => assert.equal(game.components.orbit.phase, 'won'),
  },
  prism: {
    entry: 'tools/three/reference/prism-execution.js',
    input: 'examples/prism-tide/wave.json',
    frames: 96, warmup: 16, channels: 2048, poses: 1024, maxStepReads: 0,
    samples: [1, 12, 24, 36, 48, 56, 64, 80, 96],
    verify: game => assert.deepEqual(game.components.wave, { tick: 32, direction: -1, count: 1024 }),
  },
};
