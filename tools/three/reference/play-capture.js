// Injected only into a QA build. Copy state at the end of the rendered step.
// Releasing a browser screenshot should not count as a game input.
export function installCapture() {
  const root = globalThis;
  const seen = new Set();
  let serial = 0;
  root.__capture = (tag, data = {}, done = false) => {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(tag) || seen.has(tag) || root.__tideReplayProbe)
      throw Error('Invalid or duplicate capture ' + tag);
    seen.add(tag);
    root.__tideReplayProbe = JSON.parse(
      JSON.stringify({
        ...data,
        capture: tag,
        sequence: ++serial,
        done,
        hostAudio: root.__tideHost.soundStatus?.(),
      }),
    );
  };
  if (root.__tideHost.native) {
    const step = root.__step;
    root.__step = (ms) => {
      root.__tideReplayProbe = null;
      step(ms);
    };
  } else {
    // Hold the next RAF batch, including hooks scheduled before the game.
    const raf = root.requestAnimationFrame.bind(root);
    let last = -1;
    root.requestAnimationFrame = (fn) => {
      function run(ms) {
        if (root.__tideReplayProbe && ms !== last) return raf(run);
        last = ms;
        fn(ms);
      }
      return raf(run);
    };
    root.__captureAck = () => {
      root.__tideReplayProbe = null;
    };
  }
}
