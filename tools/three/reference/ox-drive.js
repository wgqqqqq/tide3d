// Drive the unmodified game through its recording API and regular input events.
import { installDocument } from '../native/document.js';
import markup from 'qa:markup';
installDocument(markup);
globalThis.__DEMO_FIXED_STEP = true;
let seed = 42;
Math.random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
const step = globalThis.__step;
let tick = 0,
  start,
  skipped = 0;
globalThis.__step = (ms) => {
  step(ms);
  const game = globalThis.__game;
  if (tick === 0) {
    if (game?.state !== 'menu') throw Error('Expected menu after startup, got ' + game?.state);
    document.getElementById('btn-start').click();
    __keyboard('KeyW', true);
    // Simulate the countdown and first 60 racing ticks before measuring the
    // last 36 of the same 96 racing ticks as Web. Native accepts one canvas
    // submission per step. Do not submit intermediate pre-roll frames.
    const render = game.post.render;
    let racing = 0;
    try {
      game.post.render = () => {};
      while (racing < 60 && skipped < 300) {
        game.stepDemoFrame();
        skipped++;
        if (game.state === 'racing' && ++racing === 1) {
          const { x, z } = game.playerBike.pos;
          start = [x, z];
        }
      }
      if (racing !== 60) throw Error('Expected race after start');
    } finally {
      game.post.render = render;
    }
  }
  const before = game.renderer.info.render.frame;
  game.stepDemoFrame();
  const passes = game.renderer.info.render.frame - before;
  if (passes !== 8 || game.state !== 'racing') throw Error('Expected 8 passes while racing');
  if (++tick === 36) {
    __keyboard('KeyW', false);
    const { x, z } = game.playerBike.pos;
    const displacement = Math.hypot(x - start[0], z - start[1]);
    if (!(displacement > 0)) throw Error('Expected a moving player');
    globalThis.__tideReplayProbe = {
      mode: game.state,
      passes,
      skipped,
      start,
      end: [x, z],
      displacement,
    };
  }
};
