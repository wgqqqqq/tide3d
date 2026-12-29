// Injected by the comparison runner only. Use real keyboard bindings to drive
// the boat. For ablations call the bound functions directly to freeze time.
export function measure({
  renderer,
  scene,
  camera,
  game,
  path,
  cold,
  toggleLamp,
  toggleWindows,
  cycleDepth,
}) {
  const root = globalThis,
    native = root.__tideHost?.native;

  function key(code, down) {
    if (native) root.__keyboard(code, down);
    else dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
  }
  let frame = -65,
    previous = 0,
    changing = false;
  const times = [],
    samples = [];
  function snapshot(capture) {
    root.__tideReplayProbe = {
      capture,
      done: capture === 'return' || capture === 'cold',
      eye: camera.position.toArray(),
      tick: game.tick,
      harbor: {
        ...scene.userData.harbor,
        mesh: !!scene.getObjectByName('breakwater'),
        hit: !!path(),
      },
      ...(capture === 'motion' ? { times, samples } : {}),
    };
  }
  renderer.setAnimationLoop((ms) => {
    if (!native && root.__tideReplayProbe) return;
    root.__tideReplayProbe = null;
    const n = frame++;
    if (n < 0) {
      if (n >= -20) game.step();
      game.render();
      return;
    }
    if (cold) {
      if (n === 0) key('KeyW', true);
      game.step();
      game.render();
      if (n === 0) snapshot('reload');
      if (n === 65) snapshot('cold');
      return;
    }
    if (n < 6) {
      if (n === 1 || n === 2) toggleLamp();
      if (n === 2 || n === 3) toggleWindows();
      if (n >= 3) cycleDepth();
      game.render();
      snapshot(['hero', 'nospot', 'nowindows', 'always', 'never', 'restored'][n]);
      return;
    }
    if (n === 6) key('KeyW', true);
    if (n === 55) key('KeyE', true);
    if (n === 56) key('KeyE', false);
    if (n === 257) {
      key('KeyW', false);
      key('KeyS', true);
    }
    if (n === 494) key('KeyS', false);
    // Attribute each interval to the update AND draw submitted on the
    // previous callback. Do not include any readback or screenshot pauses.
    if (n >= 86 && n <= 205) {
      const msPerFrame = ms - previous;
      times.push(msPerFrame);
      samples.push({ ms: msPerFrame, changing, ...scene.userData.harbor });
    }
    previous = ms;
    const before = scene.userData.harbor.loaded;
    game.step();
    game.render();
    changing = scene.userData.harbor.loaded !== before;
    if (n === 54) snapshot('blocked');
    if (n === 63) snapshot('broken');
    if (n === 205) snapshot('motion');
    if (n === 256) snapshot('drive');
    if (n === 494) snapshot('return');
  });
}
