// Observe the real level. Synthetic keys and the paused lighting control exist
// only in this replay build. No production, dispatch or game state is written.
export function replay(game, first) {
  const root = globalThis,
    native = root.__tideHost?.native,
    data = game.scene.userData;
  const primary = first === 'yard' ? 'KeyA' : 'KeyD',
    secondary = first === 'yard' ? 'KeyD' : 'KeyA';
  const keys = new Map();
  for (const [n, code] of [
    [30, primary],
    [332, secondary],
    [419, 'KeyF'],
    [427, 'KeyP'],
    [477, 'KeyN'],
    [495, 'KeyN'],
    [537, 'KeyF'],
    [550, primary],
    [690, 'KeyM'],
    [768, 'KeyM'],
    [1280, 'KeyR'],
  ]) {
    keys.set(n, [code, true]);
    keys.set(n + 1, [code, false]);
  }
  const tags = new Map([
    [42, 'hero'],
    [204, 'storm'],
    [246, 'launch'],
    [351, 'redirect'],
    [412, 'approach'],
    [427, 'shipping'],
    [428, 'reload'],
    [482, 'offsite'],
    [540, 'return'],
    [723, 'map'],
    [1110, 'production'],
    [1260, 'result'],
    [1282, 'reset'],
  ]);
  let n = 0,
    control = false;
  // Bloom ends with a fullscreen pass, so sample the world draw itself.
  let metrics;
  const draw = game.renderer.render.bind(game.renderer);
  game.renderer.render = (scene, camera) => {
    const result = draw(scene, camera);
    if (scene === game.scene && camera === game.camera) metrics = { ...game.renderer.info.tide };
    return result;
  };
  game.renderer.setAnimationLoop(() => {
    if (!native && root.__tideReplayProbe) return;
    root.__tideReplayProbe = null;
    if (data.failure) throw Error(data.failure);
    if (game.levels.current !== 'dispatch') {
      game.render();
      return;
    }
    let capture;
    const lamp = game.scene.children.find((x) => x.isSpotLight);
    const light = lamp.intensity;
    if (control) {
      capture = 'dark';
      lamp.intensity = 0;
    } else {
      for (let i = 0; i < 6; i++) {
        ++n;
        if (keys.has(n)) {
          const [code, down] = keys.get(n);
          if (native) root.__keyboard(code, down);
          else dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
        }
        game.step();
        if (n === 1) n = data.dispatch.tick;
        capture = tags.get(n);
        if (capture) break;
      }
    }
    game.render();
    if (capture) {
      root.__tideReplayProbe = {
        capture,
        done: n === 427 || n === 1282,
        dispatch: data.dispatch,
        intensity: lamp.intensity,
        skins: metrics.gpuSkins,
        pending: metrics.pendingSurfaceMaps,
      };
    }
    if (control) lamp.intensity = light;
    control = capture === 'approach';
  });
}
