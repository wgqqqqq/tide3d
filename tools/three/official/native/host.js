import {
  TideRenderer,
  NeutralToneMapping,
  Raycaster,
  Frustum,
  Matrix4,
  AnimationMixer,
  Vector2,
  Color,
  WebGPUCoordinateSystem,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { embeddedResources } from '../../native/model-loader.js';
import { observe } from '../probe.mjs';
import { RenderPipeline } from 'three/webgpu';
import { controls } from './panel.js';
import {
  EffectComposer,
  effect,
  variations,
  assets,
  waitForModel,
  onDemand,
  bloom,
  markup,
  files,
  actions,
  checkRay,
} from 'official:inputs';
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
console.time ??= () => {};
console.timeEnd ??= () => {};
root.URLSearchParams ??= class {
  constructor(search = '') {
    this.pairs = search
      .replace(/^\?/, '')
      .split('&')
      .filter(Boolean)
      .map((s) => s.split('=').map((v) => decodeURIComponent(v.replace(/\+/g, ' '))));
  }
  get(key) {
    const v = this.pairs.find(([k]) => k === key);
    return v ? (v[1] ?? '') : null;
  }
};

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
    text: async () => new TextDecoder().decode(bytes),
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
const intervals = new Map();
let timer = 0;
root.setInterval = (fn, dt, ...args) => {
  const delay = Math.max(1, Number(dt) || 1);
  intervals.set(++timer, {
    next: clock + delay,
    delay,
    run: () => fn(...args),
  });
  return timer;
};
root.clearInterval = (id) => intervals.delete(id);
const draw = TideRenderer.prototype.render;
TideRenderer.prototype.render = function (s, c) {
  renderer = this;
  // Controls may request a blank canvas before an asynchronous scene is
  // populated in the same native tick. Only the loaded frame can be presented.
  if (onDemand && !frame && !s.children.length && !this.getRenderTarget()) return;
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
  onDemand,
  bloom,
  effect,
  core: {
    controls,
    RenderPipeline,
    EffectComposer,
    TideRenderer,
    NeutralToneMapping,
    Raycaster,
    Frustum,
    Matrix4,
    AnimationMixer,
    Vector2,
    Color,
    WebGPUCoordinateSystem,
  },
});
let first = true,
  offCaptured = false;
root.__step = () => {
  root.__tideReplayProbe = null;
  if (first) {
    first = false;
    // Match the zero-time model readiness probe on Web. OrbitControls
    // advances damping and auto-rotation even with a frozen clock.
    if (waitForModel) root.modelReady();
    // A loader may submit the environment during native initialization.
    if (renderer?.info?.render.frame) return;
  }
  if (effect && frame === 12 && !offCaptured) {
    offCaptured = true;
    root.withoutEffect();
    root.__tideReplayProbe = { capture: 'off', frame, done: false };
    return;
  }
  if (frame === 12 && variations.length) {
    const capture = variations.shift();
    const params = root.renderVariant(capture);
    root.__tideReplayProbe = { capture, params, frame, done: false };
    return;
  }
  root.tick = ++frame;
  clock = (frame * 1000) / 60;
  for (const task of intervals.values())
    if (clock >= task.next) {
      task.next += task.delay;
      task.run();
    }
  const action = actions[frame];
  for (const [clientX, clientY] of action?.moves ?? (action?.pointer ? [action.pointer] : [])) {
    root.__pointer(clientX, clientY);
    const move = (type) =>
      Object.assign(markup ? new Event(type) : { type, preventDefault() {} }, {
        clientX,
        clientY,
        offsetX: clientX,
        offsetY: clientY,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
      });
    document.getElementById('container')?.dispatchEvent(move('pointermove'));
    if (action.canvasParent) renderer.domElement.parentNode.dispatchEvent(move('pointermove'));
    renderer?.domElement.dispatchEvent(move('pointermove'));
    document.body.dispatchEvent(move('pointermove'));
    document.dispatchEvent(move('pointermove'));
    if (action.mouse) document.dispatchEvent(move('mousemove'));
    if (markup) root.dispatchEvent(move('mousemove'));
  }
  if (action?.resize) root.__resize(...action.resize);
  if (action?.orbit) {
    const element = action.element ? document.getElementById(action.element) : renderer.domElement;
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
      (type === 'pointerdown' ? element : element.ownerDocument).dispatchEvent(e);
    };
    dispatch('pointerdown', 384, 256);
    for (let i = onDemand ? 3 : 1; i <= 3; i++)
      dispatch('pointermove', 384 + (i * 56) / 3, 256 + i * 8);
    dispatch('pointerup', 440, 280);
  }
  if (action?.command) {
    const c = controls.get(action.command);
    if (!c?.enabled) throw Error('Unavailable control ' + action.command);
    if (action.times)
      root.withInputSeed(() => {
        for (let i = 0; i < action.times; i++) c.object[c.key]();
      });
    else c.object[c.key]();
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
