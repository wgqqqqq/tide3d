// Replaces the live animation loop only in the measurement bundle.
export function measure({ renderer, scene, camera, mirror, keys, update, draw, setting }) {
  const root = globalThis;
  const native = root.__tideHost?.native;
  const sun = scene.children.find((o) => o.isDirectionalLight && o.castShadow);
  const strength = mirror.strength,
    intensity = scene.environmentIntensity;
  const coated = new Map();
  let casters = 0,
    receivers = 0;
  scene.traverseVisible((o) => {
    if (!o.isMesh) return;
    if (o.castShadow) casters++;
    if (o.receiveShadow) receivers++;
    if (o.material.clearcoat > 0) coated.set(o.material, o.material.clearcoat);
  });
  const key = (code, on) => {
    if (native) root.__keyboard(code, on);
    else dispatchEvent(new KeyboardEvent(on ? 'keydown' : 'keyup', { code }));
    if (keys.has(code) !== on) throw Error('Key event was not received: ' + code);
  };
  const steps = (n) => {
    for (let i = 0; i < n; i++) update(1 / 60, keys);
  };
  const shots = [
    'hero',
    'nomirror',
    'nohdr',
    'noshadow',
    ...(coated.size ? ['bare'] : []),
    'restored',
  ];
  const times = [];
  let frame = 0,
    previous = 0;
  renderer.setAnimationLoop((ms) => {
    if (native && root.__tideReplayProbe?.done) {
      root.__tideReplayProbe = { done: true };
      return;
    }
    if (!native && root.__tideReplayProbe) return;
    root.__tideReplayProbe = null;
    let capture,
      done = false;
    const n = frame++ - 20;
    // Reassert scripted holds after host focus/blur resets. Live input still clears on blur.
    const step = n - shots.length + 1;
    if (step >= 1 && step <= 151) {
      if (!keys.has('KeyW')) key('KeyW', true);
      if (step >= 128 && setting === 'studio' && !keys.has('KeyD')) key('KeyD', true);
    }
    if (n < 0) steps(1);
    else if (n < shots.length) {
      capture = shots[n];
      mirror.strength = capture === 'nomirror' ? 0 : strength;
      scene.environmentIntensity = capture === 'nohdr' ? 0 : intensity;
      sun.castShadow = capture !== 'noshadow';
      for (const [m, v] of coated) {
        const amount = capture === 'bare' ? 0 : v;
        if (m.clearcoat !== amount) {
          m.clearcoat = amount;
          m.needsUpdate = true;
        }
      }
    } else {
      if (step <= 150) {
        if (step > 30) times.push(ms - previous);
        previous = ms;
        steps(1);
        if (step === 150) capture = 'motion';
      } else if (step === 151) {
        steps(45);
        key('KeyW', false);
        if (setting === 'studio') key('KeyD', false);
        capture = 'drive';
        done = setting !== 'forest';
      } else if (step === 152) {
        key('KeyR', true);
        steps(1);
        key('KeyR', false);
        key('KeyS', true);
        steps(6);
        key('KeyS', false);
        capture = 'stream';
      } else {
        key('KeyW', true);
        key('ShiftLeft', true);
        steps(140);
        capture = 'gate';
        done = true;
      }
    }
    draw();
    if (capture)
      root.__tideReplayProbe = {
        capture,
        done,
        eye: camera.position.toArray(),
        woodland: scene.userData.woodland,
        ...(capture === 'hero'
          ? { casters, receivers, coated: coated.size, map: sun.shadow.mapSize.toArray() }
          : {}),
        ...(capture === 'motion' ? { times } : {}),
      };
  });
}
