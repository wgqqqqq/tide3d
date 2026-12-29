// Measurement only. Advance each author's own 60 Hz simulation and deliver
// keyboard events through the host. Never write the camera, save or trial.
export function measure({ renderer, scene, camera, step, draw }) {
  const root = globalThis,
    native = root.__tideHost?.native;
  const cold = scene.userData.trial.won,
    moon = 'charged' in scene.userData.trial;
  const events = [];
  function hold(code, count = 1, capture) {
    for (let i = 1; i <= count; i++) events.push({ code, capture: i === count ? capture : null });
  }
  if (cold) {
    hold(null, 10, 'reload');
    hold('KeyR', 1, 'reset');
  } else {
    hold(null, 45, 'hero');
    hold('KeyW', 190);
    hold('KeyE', 1, 'blocked');
    hold('KeyR');
    hold(null);
    hold('KeyW', 62);
    hold('KeyE', 1, 'picked');
    hold('KeyW', 111);
    if (moon) {
      hold('KeyE', 1, 'sealed');
      hold('KeyS', 48);
      hold('KeyE', 1, 'day');
      hold('KeyF', 1, 'night');
      hold('KeyE', 1, 'charged');
      hold('KeyF');
      hold('KeyW', 51);
    }
    hold('KeyE');
    hold(null, 60, 'open');
    hold('KeyW', 68, 'win');
  }
  function key(code, down) {
    if (!code) return;
    if (native) root.__keyboard(code, down);
    else dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
  }
  const times = [];
  let i = 0,
    held,
    last;
  renderer.setAnimationLoop((ms) => {
    if (!native && root.__tideReplayProbe) return;
    root.__tideReplayProbe = null;
    const { code, capture } = events[i++];
    const moving = i - 45;
    if (moving > 31 && moving <= 151) times.push(ms - last);
    last = ms;
    if (code !== held) {
      key(held, false);
      key(code, true);
      held = code;
    }
    step();
    draw();
    if (capture)
      root.__tideReplayProbe = {
        capture,
        done: i === events.length,
        eye: camera.position.toArray(),
        trial: { ...scene.userData.trial },
        ...(capture === 'blocked' ? { times } : {}),
      };
  });
}
