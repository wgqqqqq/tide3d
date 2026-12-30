import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = pathToFileURL(
  resolve(process.env.THREE_DIR || '../three.js', 'build/three.module.js'),
).href;
const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (name === '@tide3d/three') return { shortCircuit: true, url: upstream };
    if (name === './kinetic.js') return { ...next(name, ctx), format: 'module' };
    return next(name, ctx);
  },
});
export const T = await import('@tide3d/three');
const { createKinetic } = await import('./kinetic.js');
hooks.deregister();

// Intercept the public render call to check the workload without needing a GPU.
export function capture(count) {
  const size = new T.Vector2(1920, 1080);
  let frame;
  const draw = createKinetic(
    {
      getDrawingBufferSize: (out) => out.copy(size),
      render(scene, camera) {
        assert.equal(frame, undefined);
        assert.equal(camera.aspect, size.x / size.y);
        camera.updateMatrixWorld();
        const bands = scene.children.filter((o) => o.isInstancedMesh);
        frame = { camera, bands };
      },
    },
    count,
  );
  return (time, w = 1920, h = 1080) => {
    size.set(w, h);
    frame = undefined;
    draw(time);
    assert.ok(frame);
    return frame;
  };
}
