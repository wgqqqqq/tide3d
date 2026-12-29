// Only appended in replay builds. The observer dispatches real key transitions.
// It never sets the game state or edits a checkpoint.
export function observe({ scene, camera, renderer, step, draw }, commands) {
  const root = globalThis,
    native = root.__tideHost?.native;
  let held = '',
    index = 0,
    elapsed = 0,
    steps = 0,
    frames = 0;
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
  const buttons = (next) => {
    for (const k of held) if (!next.includes(k)) emit(k, false);
    for (const k of next) if (!held.includes(k)) emit(k, true);
    held = next;
  };
  const history = [];
  let previous = '';
  renderer.setAnimationLoop(() => {
    if ((!native && root.__tideReplayProbe) || index >= commands.length) return;
    root.__tideReplayProbe = null;
    let capture;
    for (let i = 0; i < 40 && !capture; i++) {
      const [duration, keys, label] = commands[index];
      if (!elapsed) buttons(keys);
      if (duration) {
        step();
        steps++;
        elapsed++;
      }
      const s = scene.userData.trial;
      if (!s || !Number.isFinite(s.tick)) throw Error('Missing observation, step ' + steps);
      const changed = [s.phase, s.sector, s.hp, s.cores, s.blocks, s.hits, s.lane].join('/');
      if (changed !== previous || steps % 120 === 0) {
        history.push({
          step: steps,
          phase: s.phase,
          tick: s.tick,
          lane: s.lane,
          hp: s.hp,
          cores: s.cores,
          blocks: s.blocks,
          hits: s.hits,
          sector: s.sector,
          score: s.score,
        });
        previous = changed;
      }
      if (elapsed >= duration) {
        capture = label;
        index++;
        elapsed = 0;
      }
    }
    draw();
    frames++;
    if (capture)
      root.__tideReplayProbe = {
        capture,
        done: index === commands.length,
        steps,
        frames,
        trial: JSON.parse(JSON.stringify(scene.userData.trial)),
        eye: camera.position.toArray(),
        width: renderer.domElement.width,
        height: renderer.domElement.height,
        history: history.splice(0),
      };
  });
}
