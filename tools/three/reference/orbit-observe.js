// An untimed observer around the public Game methods. Kept out of the
// throughput entry so neither wrappers nor snapshot reads affect A/B/C/D.
import { Game } from '@tide3d/engine';

const reads = globalThis.__tideBehaviorTotals.byPhase = {};
for (const name of ['snapshot', 'step', 'render']) {
  const method = Game.prototype[name];
  const phase = reads[name] = { calls: 0, reads: 0 };
  Game.prototype[name] = function (...args) {
    const motion = globalThis.__tideMeasuredBehavior;
    const before = motion.poseReads;
    const result = method.apply(this, args);
    phase.calls++;
    phase.reads += motion.poseReads - before;
    return result;
  };
}
