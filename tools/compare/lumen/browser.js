import * as T from '@tide3d/three';
import { schedule } from './workloads.js';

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
const draw = schedule(renderer, chapter, window.config.sequence);
const { port1, port2 } = new MessageChannel();
// Submit a real fence for each retained frame, even on an unattached canvas.
// Waiting for the oldest fence leaves newer work free to run on the GPU.
function seal() {
  if (gpu) return device.queue.onSubmittedWorkDone();
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!fence) throw Error('WebGL fence unavailable');
  gl.flush();
  return fence;
}
async function wait(fence) {
  if (gpu) return fence;
  try {
    // A WebGL fence becomes observable in a later browser task.
    await new Promise((resolve, reject) => {
      port1.onmessage = () => {
        const status = gl.clientWaitSync(fence, 0, 0);
        if (status === gl.TIMEOUT_EXPIRED) port2.postMessage(0);
        else if (status === gl.WAIT_FAILED) reject(Error('WebGL fence failed'));
        else resolve();
      };
      port2.postMessage(0);
    });
  } finally {
    gl.deleteSync(fence);
  }
}
function still(t) {
  draw(0, t);
  return canvas.toDataURL().split(',')[1];
}
async function run([frames, batch, hz, maxInFlight = 0]) {
  const starts = [],
    submit = [],
    groups = [],
    pending = [],
    throttleMs = [];
  let peakTracked = 0;
  if (hz) await new Promise(requestAnimationFrame);
  const start = performance.now();
  for (let i = 0; i < frames; i++) {
    if (i && hz) await new Promise(requestAnimationFrame);
    const check = performance.now();
    const checked = maxInFlight && pending.length === maxInFlight;
    if (checked) await wait(pending.shift());
    const frame = performance.now();
    throttleMs.push(checked ? frame - check : 0);
    starts.push(frame - start);
    draw(i, (i % 480) / 60);
    if (maxInFlight) {
      pending.push(seal());
      peakTracked = Math.max(peakTracked, pending.length);
    } else if (gl && hz) gl.deleteSync(seal());
    submit.push(performance.now() - frame);
    if ((i + 1) % batch === 0 || i === frames - 1) {
      if (!pending.length) await wait(seal());
      else {
        // The newest fence covers preceding work on this same queue.
        await wait(pending.pop());
        if (gl) pending.forEach((fence) => gl.deleteSync(fence));
        pending.length = 0;
      }
      groups.push(performance.now() - start);
    }
  }
  const ms = performance.now() - start;
  if (gl && gl.getError() !== gl.NO_ERROR) throw Error('GL error');
  return {
    ms,
    starts,
    submit,
    groups,
    maxInFlight,
    peakTracked,
    throttleMs,
    probe: globalThis.__tideReplayProbe,
  };
}
window.bench = { backend, revision: T.REVISION, run, still };
