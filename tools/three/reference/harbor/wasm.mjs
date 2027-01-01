// Group B consumes the actual Rust/Wasm flow. Upstream Three reads ordinary
// InstancedBufferAttributes, so publish exactly the visible prefix.
import { NetworkFlow as WasmFlow } from '../../../../packages/engine/network.js';
export { RoadNetwork } from '../../../../packages/engine/network.js';
export { Delivery } from '../../../../packages/engine/delivery.js';
export class NetworkFlow extends WasmFlow {
  bind(...meshes) {
    this.draws = meshes;
    for (const m of meshes) m.frustumCulled = false;
    this.publish();
    return this;
  }
  step(closed, view, drawView) {
    const result = super.step(closed, view, drawView);
    this.publish();
    return result;
  }
  publish() {
    if (!this.draws) return;
    const size = this.sync(...this.draws);
    for (const m of this.draws) {
      m.instanceMatrix.clearUpdateRanges();
      if (size) m.instanceMatrix.addUpdateRange(0, size * 16);
    }
  }
  dispose() {
    this.draws = undefined;
    super.dispose();
  }
}
