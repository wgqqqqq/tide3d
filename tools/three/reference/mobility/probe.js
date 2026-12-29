// Replay reads game telemetry and sends key edges through the actual host.
// It never writes a pose or a result. Steady samples draw one step per RAF.
export function replay(game, scene, camera, name, agents) {
  const root = globalThis,
    native = root.__tideHost?.native;
  const now = native ? root.__tideMeasureNow : () => performance.now();
  // The WKWebView player may be the key window during capture. Only the
  // replay should drive it. Interactive builds never load this module.
  if (!native) {
    const isolate = (event) => {
      if (event.isTrusted) event.stopImmediatePropagation();
    };
    for (const type of ['keydown', 'keyup', 'pointerdown', 'pointerup', 'blur'])
      window.addEventListener(type, isolate, true);
  }
  const race = name === 'solara';
  let tick = 0,
    held = [],
    part = 0,
    local = 0,
    first = true,
    done = false,
    previous;
  const costs = [],
    inputs = [];
  const read = () => scene.userData.trial;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  function drive(s) {
    const a = s.bend;
    let target = clamp(a * 47, -2, 2);
    if (s.s < 92) target = s.s < 55 ? 0 : 3.1;
    if (s.s > 115 && s.s < 305) target = part === 2 ? 3.3 : -3.3;
    const turn = clamp((target - s.x) * 4 - s.vx * 0.37 + a * s.v * s.v * 0.086, -11, 11);
    const keys = [];
    if (part !== 1 || local < 20 || local >= 170) keys.push('KeyW');
    if (turn < -3) keys.push('KeyA');
    else if (turn > 3) keys.push('KeyD');
    if ((part !== 1 && s.s >= 2 && s.s < 92) || (Math.abs(a) < 0.008 && s.s > 240 && s.juice > 12))
      keys.push('Space');
    if (local === 1 && part > 0) keys.push('KeyR');
    if (part === 2 && (local === 552 || local === 566)) keys.push('KeyC');
    return keys;
  }
  function pickKeys() {
    if (race) return drive(read());
    if (part === 0 && (local === 144 || local === 194)) return ['KeyC'];
    if (part === 0) return local === 1 ? ['Enter'] : local === 2 || local === 210 ? ['Space'] : [];
    if (local === 1) return ['KeyB'];
    if (local === 2) return ['Enter'];
    if (local === 3 || local === 211) return ['Space'];
    if (local === 740) return ['KeyR'];
    return [];
  }
  function key(code, down) {
    if (native) root.__keyboard(code, down);
    else
      window.dispatchEvent(
        new KeyboardEvent(down ? 'keydown' : 'keyup', { code, key: code, bubbles: true }),
      );
  }
  function step() {
    local++;
    tick++;
    const next = pickKeys();
    for (const code of held) if (!next.includes(code)) key(code, false);
    for (const code of next) if (!held.includes(code)) key(code, true);
    if (next.join() !== held.join()) inputs.push([tick, next.join(',')]);
    held = next;
    game.step();
    const s = read();
    if (race) {
      if (
        game.input.held('left') !== next.includes('KeyA') ||
        game.input.held('right') !== next.includes('KeyD')
      ) {
        throw Error('Unexpected steering input at ' + tick);
      }
      if (part === 0) {
        if (s.state === 'finish') {
          part = 1;
          local = 0;
          return 'finish';
        }
        if (local > 5400) throw Error('Race stalled');
        return {
          180: 'start',
          336: 'warning',
          445: 'barrier',
          553: 'exit',
          695: 'pass',
          1120: 'ridge',
          1800: 'lap',
        }[local];
      }
      if (part === 1) {
        if (local === 740) {
          part = 2;
          local = 0;
          return 'merge';
        }
        return { 502: 'queue', 636: 'released' }[local];
      }
      if (local === 566) {
        done = true;
        return 'switch-back';
      }
      return { 522: 'impact', 552: 'switch' }[local];
    }
    if (part === 0) {
      if (local === 620) {
        part = 1;
        local = 0;
        return 'delivered';
      }
      return { 122: 'loading', 170: 'close', 205: 'hold', 215: 'open', 391: 'drop' }[local];
    }
    if (local === 740) {
      done = true;
      return 'reset';
    }
    return { 6: 'fleet', 207: 'crowd', 322: 'sort', 732: 'complete' }[local];
  }
  // 20 unmeasured warm-up frames, 90 callback intervals, no captures in between.
  const measuring = () =>
    race ? part === 0 && local >= 181 && local < 292 : part === 1 && local >= 8 && local < 119;
  let frame = 0;
  game.renderer.setAnimationLoop(() => {
    if ((!native && root.__tideReplayProbe) || done) return;
    root.__tideReplayProbe = null;
    let label;
    const t = now(),
      measure = measuring();
    if (first) {
      label = 'hero';
      first = false;
    } else
      for (let i = 0; i < (measure ? 1 : 24) && !label; i++) {
        if (!measure && measuring()) break;
        label = step();
      }
    const middle = now();
    game.render();
    const end = now();
    if (measure) {
      if (frame++ >= 21) costs.push([t - previous, middle - t, end - middle]);
      previous = t;
    }
    if (label)
      root.__tideReplayProbe = {
        capture: label,
        done,
        tick,
        trial: JSON.parse(JSON.stringify(read())),
        eye: [...camera.position.toArray(), ...camera.quaternion.toArray(), camera.fov],
        ...(agents ? { fleet: agents() } : {}),
        width: game.renderer.domElement.width,
        height: game.renderer.domElement.height,
        inputs: inputs.splice(0),
        ...(done ? { costs } : {}),
      };
  });
}
