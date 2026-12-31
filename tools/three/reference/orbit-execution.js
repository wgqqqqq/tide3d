// Only the diagnostic entry chooses a motion implementation. Both paths build
// the same level and consume live gameplay inputs, even for the timing runs.
import { SceneBehavior } from '@tide3d/three';
import { start } from '../../../examples/orbit-foundry/game';
import { graphMotion } from '../../../examples/orbit-foundry/graph-motion';
import { scriptMotion } from '../../../examples/orbit-foundry/motion';

const { behavior, verifySteps } = globalThis.__tideConfig;
if (behavior && verifySteps) {
  const counts = globalThis.__tideBehaviorTotals = {
    updates: 0, evaluated: 0, writes: 0, unchanged: 0, initialWrites: 0,
  };
  const update = SceneBehavior.prototype.update;
  SceneBehavior.prototype.update = function (...args) {
    if (this.backend !== 'rust') throw Error('Expected Rust scene execution');
    const writes = update.apply(this, args);
    if (!counts.updates) counts.initialWrites = writes;
    counts.updates++;
    counts.evaluated += this.evaluatedNodes;
    counts.writes += writes;
    if (!this.evaluatedNodes) counts.unchanged++;
    return writes;
  };
}
start(behavior ? graphMotion : scriptMotion);
