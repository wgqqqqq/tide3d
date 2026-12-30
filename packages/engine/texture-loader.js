import { DataTexture, LinearFilter, SRGBColorSpace } from '@tide3d/three';

// Keep the worker self-contained so a game remains one bundle. Neither bitmap
// expansion nor canvas readback runs on the game thread. Transfer the output.
function imageWorker() {
  self.onmessage = async ({ data: bytes }) => {
    const start = performance.now();
    let bitmap;
    try {
      if (bytes.length < 24) throw Error('Truncated image header');
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const check = (w, h) => {
        if (!w || !h || w > 4096 || h > 4096) throw Error('Expected an image up to 4096 x 4096');
      };
      // Reject oversized headers before handing the compressed data to the browser.
      if (view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a) {
        check(view.getUint32(16), view.getUint32(20));
        for (let p = 8; p + 8 <= bytes.length; p += 12 + view.getUint32(p)) {
          const type = view.getUint32(p + 4);
          if (type === 0x49444154) break; // IDAT
          if (type === 0x6163544c) throw Error('Animated PNG unsupported');
        }
      } else if (view.getUint16(0) === 0xffd8) {
        let p = 2;
        while (true) {
          if (bytes[p++] !== 0xff) throw Error('Invalid JPEG header');
          while (bytes[p] === 0xff) p++;
          const marker = bytes[p++];
          if (marker >= 0xc0 && marker <= 0xc2) {
            check(view.getUint16(p + 5), view.getUint16(p + 3));
            break;
          }
          const length = view.getUint16(p);
          if (length < 2 || marker === 0xda) throw Error('Invalid JPEG segment');
          p += length;
        }
      } else if (view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
        const chunk = view.getUint32(12);
        if (chunk === 0x56503858) { // VP8X
          if (bytes[20] & 2) throw Error('Animated WebP unsupported');
          check((view.getUint32(24, true) & 0xffffff) + 1, (view.getUint32(26, true) >>> 8) + 1);
        } else if (chunk === 0x5650384c) { // VP8L
          const size = view.getUint32(21, true);
          check((size & 16383) + 1, ((size >>> 14) & 16383) + 1);
        } else if (chunk === 0x56503820) {
          check(view.getUint16(26, true) & 16383, view.getUint16(28, true) & 16383);
        } else throw Error('Invalid WebP header');
      } else throw Error('Expected a PNG, JPEG or WebP image');
      bitmap = await createImageBitmap(new Blob([bytes]), { colorSpaceConversion: 'none' });
      const { width, height } = bitmap;
      check(width, height);
      const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bitmap, 0, 0);
      const data = new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer);
      self.postMessage({ width, height, data, decodeMs: performance.now() - start }, [data.buffer]);
    } catch (error) {
      self.postMessage({ error: String(error) });
    } finally {
      bitmap?.close();
    }
  };
}

const idle = [];
function webDecode(bytes) {
  return new Promise((resolve, reject) => {
    let worker = idle.pop();
    if (!worker) {
      const url = URL.createObjectURL(new Blob(['(', imageWorker.toString(), ')()'], {
        type: 'text/javascript',
      }));
      try {
        worker = new Worker(url);
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    const fail = (event) => {
      worker.terminate();
      reject(Error(event.message || 'Image worker stopped'));
    };
    worker.onerror = worker.onmessageerror = fail;
    worker.onmessage = ({ data }) => {
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      idle.push(worker);
      if (data.error) reject(Error(data.error));
      else resolve(data);
    };
    try {
      worker.postMessage(bytes, [bytes.buffer]);
    } catch (error) {
      fail(error);
    }
  });
}

const waiting = new Set();
const counters = {
  running: 0, peak: 0, completed: 0, cancelled: 0, failed: 0,
  decodedBytes: 0, decodeMs: 0,
};
let pendingBytes = 0;
export function textureDecodeStats() {
  return {
    backend: globalThis.__tideHost?.native ? 'rust' : 'worker',
    ...counters, queued: waiting.size, pendingBytes,
  };
}

// A cancellation hook can outlive the request. Detach the promise callbacks
// so a caller holding the hook cannot retain a resolved texture or its bytes.
function release(job) {
  pendingBytes -= job.size;
  job.resolve = job.reject = job.bytes = undefined;
}

function cancelled(job) {
  counters.cancelled++;
  const error = Error('Texture load cancelled');
  error.name = 'AbortError';
  job.reject(error);
}

async function run(job) {
  waiting.delete(job);
  counters.peak = Math.max(counters.peak, ++counters.running);
  try {
    const host = globalThis.__tideHost;
    const pending = host?.native
      ? host.decodeTexture(job.bytes, () => job.cancelled)
      : webDecode(job.bytes);
    job.bytes = undefined;
    const image = await pending;
    counters.decodeMs += image.decodeMs;
    if (job.cancelled) return cancelled(job);
    const { data, width, height } = image;
    const texture = new DataTexture(data, width, height);
    texture.colorSpace = SRGBColorSpace;
    texture.flipY = true;
    texture.minFilter = texture.magFilter = LinearFilter;
    texture.needsUpdate = true;
    counters.completed++;
    counters.decodedBytes += data.byteLength;
    job.resolve(texture);
  } catch (error) {
    if (job.cancelled) return cancelled(job);
    counters.failed++;
    job.reject(error);
  } finally {
    release(job);
    counters.running--;
    pump();
  }
}

function pump() {
  while (counters.running < 2 && waiting.size) run(waiting.values().next().value);
  if (!counters.running) while (idle.length) idle.pop().terminate();
}

export function loadTexture(source, request) {
  return new Promise((resolve, reject) => {
    const bytes = source instanceof ArrayBuffer ? new Uint8Array(source) : source;
    if (!(bytes instanceof Uint8Array)) throw TypeError('Expected encoded image bytes');
    if (!bytes.byteLength || bytes.byteLength > 32 << 20) throw RangeError('Expected 1 byte to 32 MiB');
    if (request?.cancelled) return cancelled({ reject });
    if (waiting.size >= 64 || pendingBytes + bytes.byteLength > 64 << 20)
      throw RangeError('Texture decode queue full');
    // Snapshot even a subarray. The host copies an immediately dispatched
    // native input once, so that path needs no second JS copy.
    const direct = globalThis.__tideHost?.native && counters.running < 2;
    const job = {
      bytes: direct ? bytes : new Uint8Array(bytes),
      size: bytes.byteLength, cancelled: false, resolve, reject,
    };
    waiting.add(job);
    pendingBytes += job.size;
    function cancel() {
      job.cancelled = true;
      if (waiting.delete(job)) {
        cancelled(job);
        release(job);
      }
    }
    try {
      request?.onCancel(cancel);
    } catch (error) {
      if (waiting.delete(job)) release(job);
      throw error;
    }
    pump();
  });
}
