import { kineticProbe } from './kinetic-probe.js';
// Shared by all three hosts. Keep the independent scene out of a LUMEN-only
// run, including construction of its geometry and JS animation state.
import { NoToneMapping } from '@tide3d/three';
import { createReel } from '../../../examples/lumen/reel.js';
import { createKinetic } from '../../../examples/kinetic/kinetic.js';

export function createShowcase(renderer, chapters, useBatch) {
  const reel = chapters.some((i) => i < 3) && createReel(renderer);
  const scales = chapters.includes(3) && createKinetic(renderer, undefined, useBatch);
  return (chapter, time, x, y) => {
    if (chapter === 3) {
      renderer.toneMapping = NoToneMapping;
      scales(time);
    } else reel(chapter, time, x, y);
  };
}

// Isolated lifecycle runs only. Record where application updates end and
// renderer.render starts, without wrapping per-instance property writes.
export function schedule(renderer, chapter, sequence) {
  const draw = sequence?.study
    ? kineticProbe(renderer, sequence.study)
    : createShowcase(renderer, sequence?.order ?? [chapter], sequence?.useBatch);
  if (!sequence) return (tick, t) => draw(chapter, t);
  if (renderer.isTideRenderer) renderer.info.measureTimings = true;
  const { order, span, times } = sequence;
  const now = globalThis.__native?.clock ?? (() => performance.now());
  const render = renderer.render.bind(renderer);
  const trace = (globalThis.__tideReplayProbe = []);
  let begin,
    rendering = false;
  renderer.render = (...args) => {
    // PMREM and transmission can call WebGLRenderer.render recursively.
    if (rendering) return render(...args);
    const updateMs = now() - begin;
    rendering = true;
    try {
      render(...args);
    } finally {
      rendering = false;
    }
    const info = renderer.info?.tide;
    trace.push({
      updateMs,
      calls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      instances: info?.instances,
      syncMs: info?.syncMs,
      transferBytes: info?.transferBytes,
      boundInstances: info?.boundInstances,
      instanceBytes: info?.instanceBytes,
      geometryHits: info?.geometryCacheHits,
      geometryBytes: info?.geometryBytes,
      retainedBytes: info?.geometryCacheBytes,
      envHits: info?.environmentCacheHits,
      envBakes: info?.environmentBakes,
    });
  };
  return (tick) => {
    const index = order[Math.floor(tick / span) % order.length];
    begin = now();
    draw(index, times[index] ?? (tick % span) / 60);
  };
}
