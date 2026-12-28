import { WebGLRenderer, REVISION } from '@tide3d/three';

// The interactive path leaves Game in control. For deterministic runs the
// driver owns both clocks. Fast-forward without rendering until the sample.
if (globalThis.__tideConfig) {
  const loads = globalThis.__tideEndSetup?.() ?? [];
  delete globalThis.__tideEndSetup;
  // Let the SDK install the initial models before snapshot zero. Individual
  // games own their error handlers, including recovery from a failed load.
  globalThis.__tideReady = loads.length ? Promise.allSettled(loads).then(replay) : replay();
}

function replay() {
  const { ticks, events, frames, headless } = globalThis.__tideConfig;
  const now = globalThis.__native?.clock ?? (() => performance.now());
  const game = globalThis.__tideGame;
  if (!game) throw Error('Expected the entry to call game.start()');
  const profile = {
    three: REVISION,
    gameSetupMs: now() - globalThis.__tideStart,
    logicMs: 0,
    matrixMs: [],
    frames: headless ? 0 : Math.max(frames, 1),
    steppedFrames: headless ? 0 : Math.min(ticks, frames),
    backend: null,
    adapter: null,
    deviceSetupMs: null,
    gpuTimestampMs: null,
    presentMs: null,
    memoryBytes: null,
    lastFrame: null,
    firstFrame: null,
  };
  const snapshots = [game.snapshot()];
  let current = 0,
    index = 0;
  function step() {
    const start = now();
    const begin = index;
    current++;
    while (index < events.length && events[index].tick === current) index++;
    game.step(events.slice(begin, index));
    profile.logicMs += now() - start;
  }
  function finish() {
    if (current !== ticks) throw Error('Incomplete replay');
    if (ticks) snapshots.push(game.snapshot());
    const { events, diagnostics } = snapshots.at(-1);
    profile.simulationBridge = { ...game.physics.bridge };
    globalThis.__tideReplayProbe = { snapshots, events, diagnostics, profile };
  }
  while (current < ticks - profile.steppedFrames) step();
  if (headless) finish();
  else {
    const renderer = new WebGLRenderer();
    renderer.setSize(innerWidth, innerHeight);
    renderer.shadowMap.enabled = true;
    document.body.appendChild(renderer.domElement);
    let drawn = 0;
    function draw() {
      if (current < ticks) step();
      game.render(renderer, { diagnostic: !!globalThis.__tideConfig.diagnostic });
      const { render, tide } = renderer.info;
      if (render.frame !== ++drawn) throw Error('Renderer did not accept the frame');
      profile.lastFrame = { draws: render.calls, triangles: render.triangles, ...tide };
      profile.firstFrame ??= profile.lastFrame;
      if (tide.matrixMs != null) profile.matrixMs.push(tide.matrixMs);
    }
    if (globalThis.__tideHost.native) {
      const frame = () => {
        draw();
        if (drawn < profile.frames) requestAnimationFrame(frame);
      };
      renderer.ready.then(() => requestAnimationFrame(frame));
    }
    globalThis.__tideDraw = draw;
    globalThis.__tideFinish = finish;
    return renderer.ready;
  }
}
