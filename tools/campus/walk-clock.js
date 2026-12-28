// Browser equivalent of native-walk.js. Use the application's input listeners,
// with a 30 Hz simulation clock independent of the measured wall clock.
export function installWalk() {
  const request = window.requestAnimationFrame.bind(window);
  const cancel = window.cancelAnimationFrame.bind(window);
  const queue = new Map();
  let id = 0,
    paused = false,
    scheduled = false;
  function schedule() {
    if (scheduled || paused || !queue.size) return;
    scheduled = true;
    request((time) => {
      scheduled = false;
      if (!paused) dispatch(time);
    });
  }
  function dispatch(time) {
    for (const key of [...queue.keys()]) {
      const fn = queue.get(key);
      queue.delete(key);
      fn?.(time);
    }
  }
  window.requestAnimationFrame = (fn) => {
    queue.set(++id, fn);
    schedule();
    return id;
  };
  window.cancelAnimationFrame = (key) => queue.delete(key);
  const press = (code, key, down) =>
    window.dispatchEvent(
      new KeyboardEvent(down ? 'keydown' : 'keyup', { key, code, bubbles: true, cancelable: true }),
    );
  window.__walk = async () => {
    paused = true;
    window.__start = window.__times.length;
    window.__from = { x: client.g.p.x, z: client.g.p.z };
    press('Enter', 'Enter', true);
    press('Enter', 'Enter', false);
    press('KeyW', 'w', true);
    const base = performance.now();
    const cpu = [];
    for (let i = 1; i <= 35; i++) {
      await new Promise(request);
      const t = performance.now();
      dispatch(base + (i * 1000) / 30);
      cpu.push(performance.now() - t);
    }
    press('KeyW', 'w', false);
    window.__walkCpu = cpu.slice(5);
    // Let browser automation continue taking screenshots with real RAF.
    window.requestAnimationFrame = request;
    window.cancelAnimationFrame = cancel;
  };
}
