// Only used for functional replays. Capture at exact simulation ticks, without
// interpolating or changing the game's step size. No FPS claims from this loop.
export function measure(game, wait) {
  const root = globalThis,
    native = root.__tideHost?.native;
  const keys = new Map();
  const press = (n, code, end = n + 1) => {
    keys.set(n, [code, true]);
    keys.set(end, [code, false]);
  };
  press(55, 'KeyW', 74);
  press(85, 'KeyS', 104);
  press(431, 'KeyN');
  press(454, 'KeyN');
  if (!wait) press(460, 'KeyH');
  press(474, 'KeyF');
  press(484, 'KeyP');
  press(600, 'KeyF');
  if (!wait) press(698, 'KeyH');
  press(720, 'KeyM');
  press(815, 'KeyM');
  if (!wait) press(1225, 'KeyR');
  const tags = new Map([
    [42, 'hero'],
    [204, 'storm'],
    [450, 'halt'],
    [469, 'detour'],
    [484, 'shipping'],
    [485, 'reload'],
    [583, 'away'],
    [611, 'recovered'],
    [784, 'survey'],
    [1210, 'clear'],
    [1226, 'reset'],
  ]);
  if (wait) {
    tags.delete(1226);
    tags.delete(469);
    tags.delete(611);
    tags.set(1265, 'delivered');
    tags.set(1380, 'recovered');
  }
  // Resume the script from the restored world clock on the first step.
  let n = 0;
  game.renderer.setAnimationLoop(() => {
    if (!native && root.__tideReplayProbe) return;
    root.__tideReplayProbe = null;
    let capture;
    for (let i = 0; i < 6; i++) {
      ++n;
      if (keys.has(n)) {
        const [code, down] = keys.get(n);
        if (native) root.__keyboard(code, down);
        else dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
      }
      game.step();
      if (n === 1) n = game.scene.userData.supply.tick;
      capture = tags.get(n);
      if (capture) break;
    }
    game.render();
    if (capture)
      root.__tideReplayProbe = {
        capture,
        done: n === 484 || n === (wait ? 1380 : 1226),
        supply: game.scene.userData.supply,
        docks: game.scene.userData.docks ?? null,
      };
  });
}
