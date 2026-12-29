import { TideRenderer, Raycaster, Frustum, Matrix4, AnimationMixer, Vector2, Color } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { embeddedResources } from '../../native/model-loader.js';
import { observe } from '../probe.mjs';
import { controls } from './panel.js';
import { assets, markup, files, actions, checkRay } from 'official:inputs';
import { installDocument } from '../../native/document.js';

const root = globalThis;
if (!root.__tideHost?.native) throw Error('Expected the QuickJS native host');
if (markup) {
  installDocument(markup);
  // XMP metadata includes the binary JPEG APP1 header. TextDecoder's default
  // is non-fatal, whereas the smaller GLB-only decoder rejects malformed bytes.
  root.TextDecoder = class extends TextDecoder {
    decode(input) {
      try {
        return super.decode(input);
      } catch (e) {
        if (!(e instanceof URIError)) throw e;
        const bytes = new Uint8Array(
          input.buffer ?? input,
          input.byteOffset ?? 0,
          input.byteLength,
        );
        let text = '';
        for (let i = 0; i < bytes.length; ) {
          const first = bytes[i++];
          if (first < 128) {
            text += String.fromCharCode(first);
            continue;
          }
          if (first < 194 || first > 244) {
            text += '\uFFFD';
            continue;
          }
          let need = first < 224 ? 1 : first < 240 ? 2 : 3;
          let cp = first & (127 >> (need + 1));
          let low = first === 224 ? 160 : first === 240 ? 144 : 128;
          let high = first === 237 ? 159 : first === 244 ? 143 : 191;
          while (need && i < bytes.length && bytes[i] >= low && bytes[i] <= high) {
            cp = (cp << 6) | (bytes[i++] & 63);
            need--;
            low = 128;
            high = 191;
          }
          text += need ? '\uFFFD' : String.fromCodePoint(cp);
        }
        return text.replace(/^\uFEFF/, '');
      }
    }
  };
  root.Blob = class {
    constructor(parts, options) {
      if (parts.length !== 1 || options.type !== 'image/jpeg')
        throw Error('Only JPEG image payloads supported');
      this.image = parts[0];
    }
  };
  root.createImageBitmap = async (blob) =>
    root.__tideHost.decodeGLBImage(new Uint8Array(blob.image), 'image/jpeg', 256 * 1024 * 1024);
} else {
  const elements = new Map();
  for (const [id, content] of Object.entries(files)) {
    const node = document.createElement('div');
    node.textContent = content;
    elements.set(id, node);
  }
  document.getElementById = (id) => elements.get(id) ?? null;
}
root.__tideAssets = assets;
if (!markup) {
  const make = document.createElementNS.bind(document);
  document.createElementNS = (ns, tag) => {
    const node = make(ns, tag);
    if (tag === 'img') {
      const original = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'src');
      Object.defineProperty(node, 'src', {
        set(url) {
          const data = assets[url];
          if (!data || !/[.](jpe?g|png)$/i.test(url)) return original.set.call(node, url);
          const mime = url.endsWith('.png') ? 'image/png' : 'image/jpeg';
          Object.assign(node, root.__tideHost.decodeGLBImage(data, mime, 256 * 1024 * 1024));
          node.complete = true;
          Promise.resolve().then(() => node.dispatchEvent({ type: 'load' }));
        },
      });
    }
    return node;
  };
}
root.Headers ??= class {
  constructor(values) {
    Object.assign(this, values);
  }
};
root.AbortSignal ??= class {};
root.Request ??= class {
  constructor(url, options) {
    this.url = url;
    this.signal = options?.signal;
  }
};
const requests = [];
root.fetch = async (request) => {
  const url = (typeof request === 'string' ? request : request.url).replace(/^\.\//, '');
  requests.push(url);
  if (request.signal?.aborted) throw request.signal.reason;
  const bytes = assets[url];
  if (!bytes) throw Error('No packaged resource for ' + url);
  return {
    status: 200,
    url,
    ok: true,
    arrayBuffer: async () => bytes.slice().buffer,
    json: async () => JSON.parse(new TextDecoder().decode(bytes)),
  };
};
const parse = GLTFLoader.prototype.parse;
GLTFLoader.prototype.parse = function (...args) {
  this.register(embeddedResources);
  return parse.apply(this, args);
};
let frame = 0,
  clock = 0,
  renderer;
const step = root.__step;
const draw = TideRenderer.prototype.render;
TideRenderer.prototype.render = function (s, c) {
  renderer = this;
  return draw.call(this, s, c);
};
Date.now = () => Math.floor(clock);
const warnings = new Set();
console.warn = (...args) => warnings.add(args.join(' ').slice(0, 220));
root.advance = () => step(clock);
root.contexts = new Set([root.__native.adapterName]);
observe({
  web: true,
  checkRay,
  core: { TideRenderer, Raycaster, Frustum, Matrix4, AnimationMixer, Vector2, Color },
});
let first = true;
root.__step = () => {
  root.__tideReplayProbe = null;
  if (first) {
    first = false;
    // A loader may submit the environment during native initialization.
    if (renderer?.info?.render.frame) return;
  }
  root.tick = ++frame;
  clock = (frame * 1000) / 60;
  const action = actions[frame];
  if (action?.pointer) {
    const [clientX, clientY] = action.pointer;
    root.__pointer(clientX, clientY);
    document.dispatchEvent({
      type: 'pointermove',
      clientX,
      clientY,
      pointerId: 1,
      pointerType: 'mouse',
      preventDefault() {},
    });
  }
  if (action?.resize) root.__resize(...action.resize);
  if (action?.orbit) {
    const dispatch = (type, x, y) => {
      const e = markup ? new Event(type) : { type, preventDefault() {} };
      Object.assign(e, {
        pointerId: 1,
        button: type === 'pointermove' ? -1 : 0,
        pointerType: 'mouse',
        clientX: x,
        clientY: y,
        pageX: x,
        pageY: y,
      });
      (type === 'pointerdown'
        ? renderer.domElement
        : renderer.domElement.ownerDocument
      ).dispatchEvent(e);
    };
    dispatch('pointerdown', 384, 256);
    for (let i = 1; i <= 3; i++) dispatch('pointermove', 384 + (i * 56) / 3, 256 + i * 8);
    dispatch('pointerup', 440, 280);
  }
  if (action?.command) {
    const c = controls.get(action.command);
    if (!c?.enabled) throw Error('Unavailable control ' + action.command);
    c.object[c.key]();
  }
  if (action?.capture) {
    const evidence = root.sample(1);
    root.__tideReplayProbe = {
      frame,
      evidence,
      requests,
      errors: [...warnings],
      capture: action.capture,
      done: action.done ?? false,
    };
  } else step(clock);
};
// Core constructors allocate UUIDs. Rewind once at the first direct random
// draw from the upstream module, just like the browser replay. The host module
// is the last dependency before the bundled entry. Compare QuickJS call sites.
let seed = 314159,
  started = false;
function point(frame) {
  const match = frame?.match(/eval_script:(\d+):(\d+)/);
  return match && [Number(match[1]), Number(match[2])];
}
Math.random = () => {
  if (!started) {
    const frame = point(new Error().stack.split('\n')[1]);
    if (
      frame &&
      boundary &&
      (frame[0] > boundary[0] || (frame[0] === boundary[0] && frame[1] > boundary[1]))
    ) {
      seed = 314159;
      started = true;
    }
  }
  return (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
};
const boundary = point(new Error().stack.split('\n')[0]);
