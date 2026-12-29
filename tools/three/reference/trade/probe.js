// Observe the same entry and clock in a browser and the native surface.
// Send ordinary keyboard input, never change trade state in the probe.
export function replay(game, first) {
  const root = globalThis,
    native = root.__tideHost?.native,
    data = game.scene.userData;
  const keys = new Map();
  for (const [n, key] of [
    [26, first === 'yard' ? 'KeyA' : 'KeyD'],
    [147, first === 'yard' ? 'KeyD' : 'KeyA'],
    [165, 'KeyN'],
    [184, 'KeyN'],
    [223, 'KeyF'],
    [254, 'KeyP'],
    [290, 'KeyF'],
    [335, 'KeyM'],
    [381, 'KeyM'],
    [460, 'KeyD'],
    [510, 'Space'],
    [704, 'KeyN'],
    [744, 'KeyN'],
    [812, 'KeyR'],
  ]) {
    keys.set(n, [key, true]);
    keys.set(n + 1, [key, false]);
  }
  const tags = new Map([
    [37, 'hero'],
    [132, 'launch'],
    [173, 'quotes'],
    [210, 'fleet'],
    [254, 'shipping'],
    [255, 'reload'],
    [305, 'receipt'],
    [353, 'map'],
    [420, 'result'],
    [492, 'second'],
    [518, 'auto'],
    [709, 'merchants'],
    [780, 'finish'],
    [815, 'reset'],
  ]);
  let n = 0,
    metrics;
  const render = game.renderer.render.bind(game.renderer);
  game.renderer.render = (scene, camera) => {
    const frame = render(scene, camera);
    if (scene === game.scene && camera === game.camera) metrics = game.renderer.info.tide;
    return frame;
  };
  game.renderer.setAnimationLoop(() => {
    if (!native && root.__tideReplayProbe) return;
    root.__tideReplayProbe = null;
    if (data.failure) throw Error(data.failure);
    if (game.levels.current !== 'trade') {
      game.render();
      return;
    }
    let capture;
    for (let i = 0; i < 6; i++) {
      ++n;
      if (keys.has(n)) {
        const [code, down] = keys.get(n);
        if (native) root.__keyboard(code, down);
        else dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
      }
      game.step();
      if (n === 1) n = data.trade.tick;
      capture = tags.get(n);
      if (capture) break;
    }
    game.render();
    if (capture)
      root.__tideReplayProbe = {
        capture,
        done: n === 254 || n === 815,
        trade: data.trade,
        skins: metrics.gpuSkins,
        pending: metrics.pendingSurfaceMaps,
      };
  });
}
