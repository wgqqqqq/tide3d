// Only the diagnostic entry chooses a motion implementation. Both paths build
// the same level and consume live gameplay inputs, even for the timing runs.
import './observe-behavior.js';
import { start } from '../../../examples/orbit-foundry/game';
import { graphMotion } from '../../../examples/orbit-foundry/graph-motion';
import { scriptMotion } from '../../../examples/orbit-foundry/motion';

start(globalThis.__tideConfig.behavior ? graphMotion : scriptMotion);
