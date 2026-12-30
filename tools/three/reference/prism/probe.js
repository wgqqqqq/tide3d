// Input and observation only. The game's normal step and draw functions
// are retained. The final screen pass is read on the desktop window.
export function replay(app, commands) {
  const root = globalThis,
    native = root.__tideHost?.native;
  let index = 0,
    elapsed = 0,
    steps = 0;
  function emit(code, down) {
    if (native) root.__keyboard(code, down);
    else dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true }));
  }
  app.renderer.setAnimationLoop(() => {
    if (!native && root.__tideReplayProbe) return;
    root.__tideReplayProbe = null;
    if (index === commands.length) return;
    let capture;
    for (let n = 0; n < 90 && !capture && index < commands.length; n++) {
      const [duration, key, label] = commands[index];
      if (key && elapsed === 0) emit(key, true);
      app.step();
      elapsed++;
      steps++;
      if (elapsed === duration) {
        if (key) emit(key, false);
        elapsed = 0;
        index++;
        capture = label;
      }
    }
    app.draw();
    if (capture) {
      const r = app.renderer;
      const materials = new Set(),
        lights = [];
      app.scene.traverse((o) => {
        if (o.isLight)
          lights.push({ type: o.type, shadow: !!o.castShadow, intensity: o.intensity });
        if (o.material) for (const m of [o.material].flat()) materials.add(m.type);
      });
      root.__tideReplayProbe = {
        capture,
        done: index === commands.length,
        steps,
        trial: { ...app.scene.userData.trial },
        materials: [...materials],
        lights,
        camera: app.camera.position.toArray(),
        width: r.domElement.width,
        height: r.domElement.height,
        backend: native
          ? 'Metal'
          : r.domElement.getContext('webgpu')
            ? r.backend?.isWebGPUBackend
              ? 'r188 WebGPU'
              : 'Tide WebGPU'
            : 'fallback',
      };
    }
  });
}
