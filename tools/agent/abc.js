import { WebGLRenderer } from '@tide3d/three';
// Execution-boundary diagnostic. Same seed, game setup and renderer as the
// ordinary driver. B only replays visual state and never claims gameplay.
const config = globalThis.__tideConfig;
const loads = globalThis.__tideEndSetup?.() ?? [];
delete globalThis.__tideEndSetup;
globalThis.__tideReady = Promise.allSettled(loads).then(async () => {
  const game = globalThis.__tideGame;
  const renderer = game.renderer ?? new WebGLRenderer({ antialias: !config.direct });
  if (!config.direct) game.renderer = renderer;
  renderer.info.autoReset = false;
  const now = globalThis.__native?.clock ?? (() => performance.now());
  game.snapshot();
  const tape = globalThis.__tideStateTape?.(game);
  const profile = { draws: [], triangles: [], stepMs: [], renderMs: [], frames: config.frames };
  if (config.verifySteps) profile.states = [];
  const durations = [];
  if (config.details) {
    profile.byPass = [];
    const render = renderer.render.bind(renderer);
    renderer.render = (...args) => {
      const start = now();
      const result = render(...args);
      durations.push(now() - start);
      return result;
    };
    globalThis.__tideHost.frameStats = [];
    renderer.info.measurePhases = true;
    profile.camera = [];
  }
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  if (!renderer.domElement.parentNode) document.body.appendChild(renderer.domElement);
  await renderer.ready;
  let cursor = 0,
    tick = 0;
  function draw() {
    const start = now();
    ++tick;
    if (tape?.playing) tape.apply(tick);
    else {
      const first = cursor;
      while (config.events[cursor]?.tick === tick) ++cursor;
      game.step(config.events.slice(first, cursor));
      tape?.capture(tick);
      if (profile.states) profile.states.push(JSON.stringify(game.levels.gameplay()));
    }
    const stepped = now();
    const before = renderer.info.render.frame;
    renderer.info.reset();
    game.render(renderer);
    const end = now();
    const { render } = renderer.info;
    if (render.frame <= before) throw Error('No frame submitted');
    (profile.passes ??= []).push(render.frame - before);
    if (config.details) {
      const stats = globalThis.__tideHost.frameStats;
      const {
        frameScanned,
        frameReused,
        frameChanges,
        classifyMs,
        collectMs,
        viewMs,
        frameCaptured,
        frameBytes,
        frameTopologyInvalidations,
        frameInputInvalidations,
      } = stats[0];
      profile.camera.push({
        frameScanned,
        frameReused,
        frameChanges,
        classifyMs,
        collectMs,
        viewMs,
        frameCaptured,
        frameBytes,
        frameTopologyInvalidations,
        frameInputInvalidations,
      });
      profile.byPass.push(
        stats.map((s, i) => ({
          elapsedMs: durations[i],
          matrixMs: s.matrixMs,
          matrixChecks: s.matrixChecks,
          matrixReads: s.matrixReads,
          matrixDeferred: s.matrixDeferred,
          matrixFlushed: s.matrixFlushed,
          poseMatrixBytes: s.poseMatrixBytes,
          poseResolved: s.poseResolved,
          poseChanged: s.poseChanged,
          matrixWrites: s.matrixWrites,
          batchMs: s.batchMs,
          syncMs: s.syncMs,
          submitMs: s.submitMs,
          passBytes: s.passBytes,
          worldResolved: s.worldResolved,
          worldIndexed: s.worldIndexed,
          worldPatchRows: s.worldPatchRows,
          worldRebuilds: s.worldRebuilds,
          worldSkipped: s.worldSkipped,
          framePreparedBatches: s.framePreparedBatches,
          framePreparedInstances: s.framePreparedInstances,
          viewNative: s.viewNative,
          shadowReuses: s.shadowReuses,
          texturePatchUploads: s.texturePatchUploads,
          texturePatchBytes: s.texturePatchBytes,
          textureBytes: s.textureBytes,
          textureUploads: s.textureUploads,
          transferBytes: s.transferBytes,
          materialEdits: s.materialEdits,
          materialSlots: s.materialSlots,
          materialBytes: s.materialBytes,
          passNativeMatrices: s.passNativeMatrices,
          passCameraReuses: s.passCameraReuses,
          passFrustumSkips: s.passFrustumSkips,
        })),
      );
      durations.length = 0;
      stats.length = 0;
    }
    profile.draws.push(render.calls);
    profile.triangles.push(render.triangles);
    profile.stepMs.push(stepped - start);
    profile.renderMs.push(end - stepped);
  }
  globalThis.__tideDraw = draw;
  globalThis.__tideFinish = () => {
    if (tick !== config.frames) throw Error('Incomplete input');
    if (tape) profile.stateTape = tape.finish();
    if (globalThis.__tideBehaviorTotals) {
      profile.behavior = globalThis.__tideBehaviorTotals;
      profile.behavior.poseReads = globalThis.__tideMeasuredBehavior.poseReads;
    }
    if (!tape?.playing) profile.gameplay = game.levels.gameplay();
    globalThis.__tideReplayProbe = { profile, diagnostics: game.diagnostics };
  };
  if (globalThis.__tideHost.native) {
    function animate() {
      draw();
      if (tick < config.frames) requestAnimationFrame(animate);
    }
    requestAnimationFrame(animate);
  }
});
