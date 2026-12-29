// Injected only in the external judge, after normal startup. All gameplay
// actions go through key edges. Three stationary frames also vary lighting.
export function replay(station, phase) {
  const { game, player, sun, fill } = station;
  const { scene, renderer } = game;
  const root = globalThis,
    native = root.__tideHost?.native;
  const key = (letter, down) => {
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
  const plans = {
    save: [
      ['hero', 1],
      ['sun-first', 0],
      ['unshadowed', 0],
      ['again', 0],
      ['early', 25, 'D'],
      ['too-soon', 1, 'DE'],
      ['held', 4, 'DE'],
      ['new', 1, 'R'],
      ['approach', 26, 'D'],
      ['contact', 1, 'DEP'],
      ['leave', 18, 'A'],
    ],
    resume: [
      ['reload', 0],
      ['settle', 1],
      ['repeat', 1, 'E'],
      ['west', 68, 'A'],
      ['reset', 1, 'R'],
    ],
    cleared: [
      ['reload', 0],
      ['new-game', 1],
    ],
  };
  const plan = plans[phase];
  let i = 0,
    held = '';
  const wasCasting = sun.castShadow;
  renderer.setAnimationLoop(() => {
    if (!native && root.__tideReplayProbe) return;
    root.__tideReplayProbe = null;
    const [tag, ticks, keys = ''] = plan[i++];
    if (tag === 'sun-first') scene.add(fill);
    if (tag === 'unshadowed') sun.castShadow = false;
    if (tag === 'again') {
      sun.castShadow = wasCasting;
      scene.add(sun.parent);
    }
    for (const letter of held) if (!keys.includes(letter)) key(letter, false);
    for (const letter of keys) if (!held.includes(letter)) key(letter, true);
    held = keys;
    for (let n = 0; n < ticks; n++) game.step();
    game.render();
    root.__tideReplayProbe = {
      capture: tag,
      done: i === plan.length,
      tick: game.tick,
      trial: { ...scene.userData.trial },
      position: player.position.toArray(),
      sun: sun.castShadow,
      fill: fill.castShadow,
      shadows: renderer.shadowMap.enabled,
      fillFirst: scene.children.indexOf(fill) < scene.children.indexOf(sun.parent),
      size: [renderer.domElement.width, renderer.domElement.height],
    };
  });
}
