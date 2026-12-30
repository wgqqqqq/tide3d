import * as T from '@tide3d/three';
import { createReel } from './reel.js';

const canvas = document.createElement('canvas');
// Observe the actual SDK queue without substituting a different device.
let device;
const gpu = !!T.TideRenderer;
if (gpu) {
  const request = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (...args) {
    device = await request.apply(this, args);
    return device;
  };
}
const renderer = new T.WebGLRenderer({ canvas, antialias: false });
const { width, height, chapter } = window.config;
renderer.setSize(width, height, false);
await renderer.ready;
const gl = gpu ? null : renderer.getContext();
const backend = gpu
  ? device.adapterInfo.description || device.adapterInfo.vendor
  : gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
const draw = createReel(renderer);
const { port1, port2 } = new MessageChannel();
async function drain() {
  if (gpu) return device.queue.onSubmittedWorkDone();
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  // WebGL sync objects must be polled in a later task. Only poll at batch
  // boundaries, never in the middle of the power/60 Hz sample.
  await new Promise((resolve, reject) => {
    port1.onmessage = () => {
      const status = gl.clientWaitSync(fence, 0, 0);
      if (status === gl.TIMEOUT_EXPIRED) port2.postMessage(0);
      else if (status === gl.WAIT_FAILED) reject(Error('WebGL fence failed'));
      else resolve();
    };
    port2.postMessage(0);
  });
  gl.deleteSync(fence);
}
function still(t) {
  draw(chapter, t);
  return canvas.toDataURL().split(',')[1];
}
async function run([frames, batch, hz]) {
  const starts = [],
    submit = [],
    groups = [];
  if (hz) await new Promise(requestAnimationFrame);
  const start = performance.now();
  for (let i = 0; i < frames; i++) {
    if (i && hz) await new Promise(requestAnimationFrame);
    const frame = performance.now();
    starts.push(frame - start);
    draw(chapter, (i % 480) / 60);
    // An unattached canvas has no compositor to trigger WebGL dispatch.
    // A per-frame fence seals the render pass. Wait only at the final drain.
    if (gl && hz) {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      gl.deleteSync(sync);
    }
    submit.push(performance.now() - frame);
    if ((i + 1) % batch === 0 || i === frames - 1) {
      await drain();
      groups.push(performance.now() - start);
    }
  }
  const ms = performance.now() - start;
  if (gl && gl.getError() !== gl.NO_ERROR) throw Error('GL error');
  return { ms, starts, submit, groups };
}
window.bench = { backend, revision: T.REVISION, run, still };
