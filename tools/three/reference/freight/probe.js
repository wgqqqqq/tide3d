// Measurement builds only. Reuse the game's actual keyboard, fixed step and
// render methods. The 180 intervals include motion, a cell exchange and draws.
export function measure({ game, scene, camera, fleet, mode }) {
  const root = globalThis,
    native = root.__tideHost?.native;
  const now = native ? root.__tideMeasureNow : () => performance.now();
  const cold = fleet.stats.tick > 0;
  const qa = mode === 'voyage';
  const keys = new Map(),
    frames = [];
  const tap = (code, n) => {
    keys.set(n, [code, true]);
    keys.set(n + 1, [code, false]);
  };
  function key(code, down) {
    if (native) root.__keyboard(code, down);
    else dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
  }
  const tags = new Map();
  if (cold) {
    tags.set(1, 'reload');
    tap('KeyR', 10);
    tags.set(10, 'reset');
  } else {
    if (qa) tap('KeyB', 4);
    else tap('KeyM', 4);
    keys.set(21, ['KeyW', true]);
    tap('KeyC', 36);
    tap('KeyE', 76);
    if (qa) {
      for (const [n, tag] of [
        [20, 'hero'],
        [74, 'blocked'],
        [83, 'breach'],
        [224, 'outbound'],
        [270, 'overview'],
        [342, 'away'],
        [634, 'home'],
      ])
        tags.set(n, tag);
      tap('KeyU', 218);
      tap('KeyM', 230);
      tap('KeyM', 310);
      keys.set(334, ['KeyW', false]);
      keys.set(335, ['KeyS', true]);
      keys.set(612, ['KeyS', false]);
      tap('KeyP', 634);
    } else if (mode === 'soak') {
      // Two returns to port, then sail out again. Both automatic checkpoints
      // (ticks 900 and 1800) land inside the measured interval.
      for (const offset of [0, 720]) {
        keys.set(368 + offset, ['KeyW', false]);
        keys.set(369 + offset, ['KeyS', true]);
        keys.set(705 + offset, ['KeyS', false]);
        keys.set(706 + offset, ['KeyW', true]);
      }
      tags.set(1901, 'hero');
    } else tags.set(281, 'hero');
  }
  let n = 0,
    last,
    update,
    draw,
    prev,
    prior;
  const end = Math.max(...tags.keys());
  rendererLoop();
  function rendererLoop() {
    game.renderer.setAnimationLoop((ms) => {
      if (!native && root.__tideReplayProbe) return;
      root.__tideReplayProbe = null;
      n++;
      if (!qa && n >= 102 && n <= end) {
        frames.push([
          ms - last,
          update,
          draw,
          prev.active,
          prev.moving,
          prev.yielding,
          prev.visible,
          prev.submitted,
          prev.deliveries,
          prev.detours,
          prev.checksum,
          prior,
        ]);
      }
      last = ms;
      if (keys.has(n)) key(...keys.get(n));
      const t = now();
      game.step();
      const middle = now();
      game.render();
      update = middle - t;
      draw = now() - middle;
      prev = scene.userData.shipping;
      prior = scene.userData.harbor.loaded;
      if (tags.has(n)) {
        root.__tideReplayProbe = {
          capture: tags.get(n),
          done: n === end,
          eye: camera.position.toArray(),
          tick: game.tick,
          shipping: { ...prev },
          harbor: { ...scene.userData.harbor },
          ...(qa ? {} : { frames }),
        };
      }
    });
  }
}
