// The native window accepts one submission per frame. Fold startup draws
// into the first animation frame without changing the author's scene.
export function firstFrame(renderer) {
  const render = renderer.render.bind(renderer);
  const loop = renderer.setAnimationLoop.bind(renderer);
  let running = false;
  renderer.setAnimationLoop = (fn) => {
    running = !!fn;
    return loop(fn);
  };
  renderer.render = (...args) => {
    if (running) return render(...args);
  };
}
