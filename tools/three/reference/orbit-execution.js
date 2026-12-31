// Only the diagnostic entry chooses a motion implementation. Both paths build
// the same level and consume live gameplay inputs, even for the timing runs.
import { SceneBehavior } from '@tide3d/three';
import { start } from '../../../examples/orbit-foundry/game';
import { graphMotion } from '../../../examples/orbit-foundry/graph-motion';
import { scriptMotion } from '../../../examples/orbit-foundry/motion';

const { behavior, verifySteps, details, publishPoses } = globalThis.__tideConfig;
if (publishPoses) {
  // Matched control on the same native host. Hide only the optional pose
  // capability during construction. Keep the actual graph and game intact.
  const host = globalThis.__tideHost;
  const create = host.createSimulation.bind(host);
  host.createSimulation = () => {
    const simulation = create();
    const graph = simulation.createBehaviorGraph.bind(simulation);
    simulation.createBehaviorGraph = (...args) => {
      const result = graph(...args);
      result.configurePoses = undefined;
      return result;
    };
    return simulation;
  };
}
if (behavior && (verifySteps || details)) {
  const counts = globalThis.__tideBehaviorTotals = {
    updates: 0, evaluated: 0, writes: 0, unchanged: 0, initialWrites: 0,
    directPoses: 0, directChanges: 0, published: 0, poseReads: 0,
  };
  const update = SceneBehavior.prototype.update;
  SceneBehavior.prototype.update = function (...args) {
    if (this.backend !== 'rust') throw Error('Expected Rust scene execution');
    const writes = update.apply(this, args);
    if (!counts.updates) counts.initialWrites = writes;
    counts.directPoses = this.directPoses;
    counts.directChanges += this.directChanges;
    counts.published += writes - this.directChanges;
    // Read the counter after the last draw, including explicit game queries.
    globalThis.__tideMeasuredBehavior = this;
    counts.updates++;
    counts.evaluated += this.evaluatedNodes;
    counts.writes += writes;
    if (!this.evaluatedNodes) counts.unchanged++;
    return writes;
  };
}
start(behavior ? graphMotion : scriptMotion);
