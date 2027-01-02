;globalThis.__tideReady.then(() => {
  let frame = 0;
  function snapshot() {
    const game = globalThis.__tideGame;
    const tick = game.tick;
    if (tick !== ++frame) throw Error('Replay tick mismatch at frame ' + frame);
    const state = { frame, tick };
    if (frame === 1600) {
      const h = game.levels.gameplay().components.harbor;
      Object.assign(state, {
        capture: 'step-1600', agents: h.totalAgents, violations: h.violations,
        result: h.result, selected: h.manifest?.key, arrival: h.arrival, order: h.orderStatus,
      });
      globalThis.__tideFinish();
      const { diagnostics, profile } = globalThis.__tideReplayProbe;
      if (diagnostics.length || profile.checkpoints.length !== 23 || state.result !== 'won' ||
          state.selected !== 'veh-0259' || state.arrival !== 1311 ||
          state.order.arrivedTick !== 1505 || state.order.destinationStock !== 64)
        throw Error('Invalid final state');
      state.done = true;
    } else requestAnimationFrame(snapshot);
    globalThis.__tideReplayProbe = state;
  }
  requestAnimationFrame(snapshot);
});
