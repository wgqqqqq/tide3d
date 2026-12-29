// The normal games have no replay import. Only an instrumented build calls
// this after startup. Do not override the game clock, inventory, or player.
export function replay({ renderer, scene, camera, step, draw }, commands, stride = 60) {
  const root = globalThis,
    native = root.__tideHost?.native;
  let held = '',
    index = 0,
    elapsed = 0,
    frames = 0,
    steps = 0;
  const emit = (letter, down) => {
    const code = 'Key' + letter;
    if (native) root.__keyboard(code, down);
    else
      dispatchEvent(
        new KeyboardEvent(down ? 'keydown' : 'keyup', {
          code,
          key: letter.toLowerCase(),
          bubbles: true,
        }),
      );
  };
  function buttons(next) {
    for (const k of held) if (!next.includes(k)) emit(k, false);
    for (const k of next) if (!held.includes(k)) emit(k, true);
    held = next;
  }
  const history = [];
  let before;
  renderer.setAnimationLoop(() => {
    if (!native && root.__tideReplayProbe) return;
    root.__tideReplayProbe = null;
    let capture;
    for (let i = 0; i < stride && !capture; i++) {
      const [duration, keys = '', label, when] = commands[index];
      if (elapsed === 0 && (keys === 'P' || label === 'reload'))
        before = { ...scene.userData.trial };
      buttons(keys);
      step();
      elapsed++;
      steps++;
      const s = scene.userData.trial;
      if (!s || !Number.isFinite(s.tick)) throw Error('Missing observation at step ' + steps);
      if (steps % 60 === 0) history.push({ ...s });
      if (elapsed >= duration || when?.(s, elapsed)) {
        capture = label;
        index++;
        elapsed = 0;
      }
    }
    draw();
    frames++;
    if (capture) {
      root.__tideReplayProbe = {
        capture,
        done: index === commands.length,
        steps,
        frames,
        trial: { ...scene.userData.trial },
        eye: camera.position.toArray(),
        width: renderer.domElement.width,
        height: renderer.domElement.height,
        draws: renderer.info.render.calls,
        triangles: renderer.info.render.triangles,
        history: history.splice(0),
        ...(before ? { before } : {}),
      };
      before = undefined;
    }
  });
}
