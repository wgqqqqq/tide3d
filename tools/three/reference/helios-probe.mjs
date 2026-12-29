// Inserted only by showcases.mjs. The interactive build keeps its live clock.
export function measure({ renderer, scene, camera, keys, update, draw, bloom }) {
  const root = globalThis;
  const native = root.__tideHost?.native;
  function key(code, on) {
    if (native) root.__keyboard(code, on);
    else dispatchEvent(new KeyboardEvent(on ? 'keydown' : 'keyup', { code }));
    if (keys.has(code) !== on) throw Error('Lost key ' + code);
  }
  const times = [];
  // Let presentation settle before the first checkpoint. Advance the
  // simulation for only the final twenty ticks so the camera is unchanged.
  let frame = -110,
    previous = 0;
  renderer.setAnimationLoop((ms) => {
    if (native && root.__tideReplayProbe?.done) {
      root.__tideReplayProbe = { done: true };
      return;
    }
    if (!native && root.__tideReplayProbe) return;
    root.__tideReplayProbe = null;
    let capture;
    const n = frame++,
      step = n - 2;
    if (n < -20) {
      draw();
      return;
    }
    if (n < 0) update(1 / 60, keys);
    else if (n < 3) {
      capture = ['hero', 'nobloom', 'restored'][n];
      if (n > 0) {
        key('KeyB', true);
        key('KeyB', false);
        if (bloom.enabled !== (n === 2)) throw Error('Bloom toggle failed');
      }
    } else if (step <= 480) {
      if (!keys.has('KeyW')) key('KeyW', true);
      if (step > 30 && step <= 150) times.push(ms - previous);
      previous = ms;
      update(1 / 60, keys);
      if (step === 150) capture = 'motion';
      if (step === 210) capture = 'drive';
      if (step === 480) capture = 'vista';
    } else {
      key('KeyW', false);
      key('KeyR', true);
      update(1 / 60, keys);
      key('KeyR', false);
      capture = 'reset';
    }
    draw();
    if (capture)
      root.__tideReplayProbe = {
        capture,
        done: capture === 'reset',
        eye: camera.position.toArray(),
        flight: { ...scene.userData.flight },
        ...(capture === 'motion' ? { times } : {}),
      };
  });
}
