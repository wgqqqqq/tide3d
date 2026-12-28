// Appended to the example only for verification. No game state is written.
// Each step returns a host input command once its observed predicate holds.
const readIsles = () => ({
  tick: game.tick,
  phase: session.phase,
  muted: game.audio.muted,
  wide: map,
  x: game.find('player').position.x,
  z: game.find('player').position.z,
  courier: game.find('courier').position.z,
  wind: game.quests.get('wind'),
  shells: game.quests.get('shells'),
  gate: game.quests.get('gate'),
  beacon: game.quests.get('beacon'),
  items: [...picked],
  saved,
  friends: game.query('friend').length,
});
const stages =
  game.quests.get('wind') === 0
    ? [
        ['menu', (s) => s.phase === 'menu' && s.tick > 10, 'click'],
        ['port', (s) => s.phase === 'playing', 'KeyP'],
        ['paused', (s) => s.phase === 'paused', 'KeyM'],
        ['muted', (s) => s.muted && s.phase === 'paused', 'KeyM', 'KeyP', '+ArrowUp'],
        ['locked', (s) => s.z < -6.19, 'KeyE'],
        ['denied', (s) => !s.gate && s.z > -6.3 && s.courier === -4, '-ArrowUp', '+KeyS'],
        ['shell', (s) => s.shells === 1 && s.z >= 4.9, '-KeyS', '+KeyW'],
        ['home', (s) => s.z <= 0.2, '-KeyW', '+KeyA'],
        ['grove', (s) => s.x <= -14.7 && s.wind === 1 && s.saved, '-KeyA'],
      ]
    : [
        [
          'restored',
          (s) =>
            s.phase === 'menu' &&
            s.tick > 10 &&
            s.wind === 1 &&
            s.shells === 1 &&
            s.items.includes('grove.wind'),
          'Space',
          '+KeyD',
        ],
        ['mill', (s) => s.x >= 14.7 && s.wind === 2, '-KeyD', '+ArrowLeft'],
        ['crossing', (s) => s.x < 0.2, '-ArrowLeft', '+KeyQ', '-KeyQ'],
        ['map', (s) => s.wide, 'KeyQ', '+ArrowUp'],
        ['gate', (s) => s.z < -6.19 && !s.gate && s.courier === -4, '-ArrowUp', 'KeyE'],
        ['open', (s) => s.gate && s.courier < -4.3, '+ArrowUp'],
        ['escort', (s) => s.z < -13.7, '-ArrowUp'],
        ['arrival', (s) => s.courier === -14 && !s.beacon, 'KeyE'],
        ['finish', (s) => s.phase === 'finished' && s.beacon === 1 && s.saved, 'KeyR'],
        [
          'restart',
          (s) =>
            s.phase === 'playing' &&
            s.items.length === 0 &&
            !s.wind &&
            !s.beacon &&
            !s.gate &&
            !s.shells &&
            s.courier === -4 &&
            s.friends === 1,
        ],
      ];
let sequence = 0,
  lastTick = 0;
globalThis.readIsles = readIsles;
globalThis.nextIsles = () => {
  const state = readIsles();
  const [capture, match, ...actions] = stages[sequence];
  if (state.tick - lastTick > 540)
    throw Error('Timed out at ' + capture + ' ' + JSON.stringify(state));
  if (state.tick - lastTick < (capture === 'finish' ? 27 : 9) || !match(state)) return null;
  lastTick = state.tick;
  return { capture, ...state, actions, done: ++sequence === stages.length };
};
if (globalThis.__tideHost.native) {
  const step = globalThis.__step;
  globalThis.__step = (ms) => {
    if (sequence >= stages.length) return;
    step(ms);
    const sample = (globalThis.__tideReplayProbe = globalThis.nextIsles());
    if (!sample) return;
    sample.audio = globalThis.__tideHost.soundStatus();
    for (const action of sample.actions) {
      if (action === 'click') {
        for (const down of [true, false])
          globalThis.__pointerButton(innerWidth * 0.7, innerHeight * 0.9, down);
      } else if (action.startsWith('+') || action.startsWith('-')) {
        globalThis.__keyboard(action.slice(1), action[0] === '+');
      } else {
        globalThis.__keyboard(action, true);
        globalThis.__keyboard(action, false);
      }
    }
  };
}
