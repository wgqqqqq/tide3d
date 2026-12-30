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
  const { ticks, events, frames, headless, levelTicks, stepsPerFrame = 1, saveSlot } = globalThis.__tideConfig;
  const pipeline = !!globalThis.__tideConfig.maxInFlight;
  const tracing = globalThis.__tideConfig.paced || globalThis.__tideConfig.trace;
  // Sparse visual sampling still executes every fixed step and every input.
  if (!Number.isSafeInteger(stepsPerFrame) || stepsPerFrame < 1 || (tracing && stepsPerFrame !== 1))
    throw Error('Invalid replay stride');
  const inspect = levelTicks && new Set(levelTicks);
  const now = globalThis.__native?.clock ?? (() => performance.now());
  const game = globalThis.__tideGame;
  if (!game) throw Error('Expected the entry to call game.start()');
  const profile = {
    three: REVISION,
    gameSetupMs: now() - globalThis.__tideStart,
    logicMs: 0,
    ...(inspect && { checkpoints: [] }),
    ...(tracing && { stepMs: [], draws: [], triangles: [], syncMs: [], batchMs: [] }),
    ...(pipeline && { draws: [], triangles: [] }),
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
    const elapsed = now() - start;
    profile.logicMs += elapsed;
    if (tracing) profile.stepMs.push(elapsed);
    // Explicit opt-in for games with levels. Keep inspections out of stepMs,
    // but charge their cost to the full frame that actually performed them.
    if (inspect?.has(current)) {
      profile.checkpoints.push({ tick: game.tick, state: game.levels.gameplay() });
    }
  }
  function finish() {
    if (current !== ticks) throw Error('Incomplete replay');
    if (ticks) snapshots.push(game.snapshot());
    const { events, diagnostics } = snapshots.at(-1);
    profile.simulationBridge = snapshots.at(-1).bridge;
    if (saveSlot) profile.saveText = globalThis.__tideStorage.getItem(saveSlot);
    globalThis.__tideReplayProbe = { snapshots, events, diagnostics, profile };
  }
  // Game.render only applies effects to its own renderer. Match interactive
  // setup before fast-forward so input can also toggle effects and exposure.
  // Preserve the ordinary, single-pass replay defaults for games without one.
  if (!headless && game.postProcess) game.renderer ??= new WebGLRenderer({ antialias: true });
  while (current < ticks - profile.steppedFrames * stepsPerFrame) step();
  if (headless) finish();
  else {
    const renderer = game.renderer ?? new WebGLRenderer();
    let passStats;
    const phases = tracing && globalThis.__tideConfig.renderPhases ? { now } : undefined;
    if (tracing || globalThis.__tideConfig.measureTimings) renderer.info.measureTimings = true;
    if (phases) {
      renderer.info.measurePhases = true;
      profile.renderPhases = [];
    }
    renderer.setSize(innerWidth, innerHeight);
    renderer.shadowMap.enabled = true;
    if (!renderer.domElement.parentNode) document.body.appendChild(renderer.domElement);
    const ready = globalThis.__tideConfig.prewarm
      ? renderer.ready.then(async () => {
          const start = now();
          await renderer.compileAsync(game.scene, game.camera, { includeInvisible: true });
          if (renderer.info.render.frame || !renderer.info.prewarm)
            throw Error('Expected pipeline prewarm before the first frame');
          profile.prewarm = { ...renderer.info.prewarm, elapsedMs: now() - start };
        })
      : renderer.ready;
    if (tracing) {
      profile.membershipHits = [];
      profile.membershipChecks = [];
      profile.worldBytes = [];
      profile.worldPatchRows = [];
      if (!globalThis.__tideHost.native) {
        profile.rasterPipelineCreations = [];
        profile.rasterPipelineCount = [];
      }
    }
    let drawn = 0;
    function draw() {
      for (let i = 0; i < stepsPerFrame && current < ticks; i++) step();
      if (game.postProcess && !passStats) {
        game.renderer = renderer;
        renderer.info.autoReset = false;
        passStats = globalThis.__tideHost.frameStats = [];
        profile.passes = new Array(drawn).fill(1);
      }
      const before = renderer.info.render.frame;
      if (passStats) {
        renderer.info.reset();
        passStats.length = 0;
      }
      game.render(renderer, { diagnostic: !!globalThis.__tideConfig.diagnostic, phases });
      const { render } = renderer.info;
      const accepted = render.frame - before;
      if (!Number.isSafeInteger(accepted) || accepted < 1 ||
          (!game.postProcess?.enabled && accepted !== 1) ||
          (passStats && passStats.length !== accepted))
        throw Error('Renderer did not accept the frame');
      drawn++;
      // Calls and triangles span every pass. Scene counters belong to the
      // last camera draw (reflections may precede it), before the fullscreen
      // resolve and HUD. A shader-only scene starts with a plain target pass.
      let tide = renderer.info.tide;
      if (passStats) {
        profile.passes.push(accepted);
        tide = passStats[0];
        for (const pass of passStats) if (pass.cameraTarget != null) tide = pass;
      }
      if (inspect?.has(current) && tracing && renderer.residency) {
        const residency = renderer.residency();
        if (residency) (profile.residency ??= []).push({ tick: current, ...residency });
      }
      if (pipeline) {
        if (!globalThis.__tideHost.native) profile.draws.push(render.calls);
        profile.triangles.push(render.triangles);
      }
      if (tracing) {
        if (game.tick !== drawn) throw Error('Expected one simulation step per drawn frame');
        // Native counters are available only after the host records the draw.
        if (!globalThis.__tideHost.native) {
          profile.draws.push(render.calls);
          profile.rasterPipelineCreations.push(tide.rasterPipelineCreations ?? null);
          profile.rasterPipelineCount.push(tide.rasterPipelineCount ?? null);
        }
        profile.membershipHits.push(tide.membershipHits ?? 0);
        profile.membershipChecks.push(tide.membershipChecks ?? 0);
        profile.worldBytes.push(tide.worldBytes ?? 0);
        profile.worldPatchRows.push(tide.worldPatchRows ?? 0);
        profile.triangles.push(render.triangles);
        profile.syncMs.push(tide.syncMs ?? null);
        profile.batchMs.push(tide.batchMs ?? null);
        if (phases) {
          const { materialMs, overlayMs, renderMs } = phases;
          const { collectMs, viewMs, classifyMs, nodesVisited } = tide;
          profile.renderPhases.push({
            materialMs, overlayMs, renderMs, collectMs, viewMs, classifyMs, nodesVisited,
            frameScanned: tide.frameScanned, frameReused: tide.frameReused,
            frameChanges: tide.frameChanges, frameFallbacks: tide.frameFallbacks,
            textureBytes: tide.textureBytes, textureUploads: tide.textureUploads,
            frameCaptured: tide.frameCaptured, frameBytes: tide.frameBytes,
            extractionMapped: tide.extractionMapped,
            extractionChanges: tide.extractionChanges,
            frameLiveChanges: tide.frameLiveChanges,
            frameCandidateChanges: tide.frameCandidateChanges,
            frameInputInvalidations: tide.frameInputInvalidations,
            frameTopologyInvalidations: tide.frameTopologyInvalidations,
            backendMs: tide.submitMs, transferBytes: tide.transferBytes, instanceBytes: tide.instanceBytes,
          });
        }
      }
      profile.lastFrame = { draws: render.calls, triangles: render.triangles, ...tide };
      profile.firstFrame ??= profile.lastFrame;
      if (tide.boundInstances) {
        const range = (profile.boundInstances ??= { frames: 0, min: Infinity, max: 0 });
        range.frames++;
        range.min = Math.min(range.min, tide.boundInstances);
        range.max = Math.max(range.max, tide.boundInstances);
      }
      if (tide.matrixMs != null) profile.matrixMs.push(tide.matrixMs);
    }
    if (globalThis.__tideHost.native) {
      const frame = () => {
        draw();
        if (drawn < profile.frames) requestAnimationFrame(frame);
      };
      ready.then(() => requestAnimationFrame(frame));
    }
    globalThis.__tideDraw = draw;
    globalThis.__tideFinish = finish;
    return ready;
  }
}
