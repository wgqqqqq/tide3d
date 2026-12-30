// Small, platform-independent pixel font. The seven bits in each column
// run from top to bottom. Unsupported characters use an explicit '?'.
import {
  DataTexture,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  SRGBColorSpace,
  Vector3,
} from '@tide3d/three';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 /-:+.!?%';
const columns = [
  '7e0909097e',
  '7f49494936',
  '3e41414122',
  '7f4141221c',
  '7f49494941',
  '7f09090901',
  '3e41495172',
  '7f0808087f',
  '00417f4100',
  '2040413f01',
  '7f08142241',
  '7f40404040',
  '7f020c027f',
  '7f0408107f',
  '3e4141413e',
  '7f09090906',
  '3e4151215e',
  '7f09192946',
  '2649494932',
  '01017f0101',
  '3f4040403f',
  '1f2040201f',
  '7f2018207f',
  '6314081463',
  '0304780403',
  '6151494543',
  '3e5149453e',
  '00427f4000',
  '4261514946',
  '2241494936',
  '1814127f10',
  '2745454539',
  '3e49494932',
  '0161110907',
  '3649494936',
  '264949493e',
  '0000000000',
  '2010080402',
  '0808080808',
  '0000360000',
  '08083e0808',
  '0000606000',
  '00005f0000',
  '0201510906',
  '2313086462',
].map((code) => code.match(/../g).map((byte) => parseInt(byte, 16)));
const anchors = ['top-left', 'top-right', 'bottom', 'center'];
function draw(text, color, progress) {
  const width = 32 + text.length * 18,
    height = progress == null ? 41 : 51;
  const data = new Uint8Array(width * height * 4);
  function dot(x, y, c) {
    const i = 4 * (y * width + x);
    data[i] = c >> 16;
    data[i + 1] = c >> 8;
    data[i + 2] = c;
    data[i + 3] = 255;
  }
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const dx = Math.min(x, width - 1 - x),
        dy = Math.min(y, height - 1 - y);
      if (dx + dy < 8) continue;
      let c = dx + dy < 10 || Math.min(dx, dy) < 2 ? 0x417590 : 0x082238;
      if (progress != null && y >= 36 && y < 41 && dx >= 16)
        c = x - 16 < (width - 32) * progress ? color : 0x32506b;
      dot(x, y, c);
    }
  for (let i = 0; i < text.length; i++) {
    const bits = columns[alphabet.indexOf(text[i])] ?? columns[alphabet.indexOf('?')];
    for (let x = 0; x < 15; x++)
      for (let y = 0; y < 21; y++)
        if (bits[Math.floor(x / 3)] & (1 << Math.floor(y / 3))) dot(17 + i * 18 + x, 10 + y, color);
  }
  return { data, width, height };
}

function plane() {
  const mesh = new Mesh(
    new PlaneGeometry(),
    new MeshBasicMaterial({
      fog: false,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  mesh.matrixAutoUpdate = false;
  mesh.renderOrder = 10000;
  return mesh;
}

const identity = new Matrix4();

function viewport(scene, camera) {
  camera.updateWorldMatrix(true, false);
  scene.updateWorldMatrix(true, false);
  const a = new Vector3(-1, 1, -0.98).applyMatrix4(camera.projectionMatrixInverse);
  const b = new Vector3(1, -1, -0.98).applyMatrix4(camera.projectionMatrixInverse);
  const view = new Matrix4().copy(scene.matrixWorld);
  // A detached screen root normally has no transform. Snapshot the camera
  // even here so a mount listener cannot change a later panel's placement.
  if (view.equals(identity)) view.copy(camera.matrixWorld);
  else view.invert().multiply(camera.matrixWorld);
  const e = view.elements;
  const add = (mesh, x, y, width, height) => {
    mesh.layers.mask = camera.layers.mask;
    // view * translate(x, y, z) * scale(width, height, 1). Write each
    // column once, preserving the full projective row and the public Matrix4.
    const m = mesh.matrix.elements;
    for (let i = 0; i < 4; ++i) {
      m[i] = e[i] * width;
      m[i + 4] = e[i + 4] * height;
      m[i + 8] = e[i + 8];
      m[i + 12] = e[i] * x + e[i + 4] * y + e[i + 8] * a.z + e[i + 12];
    }
    mesh.matrixWorldNeedsUpdate = true;
    scene.add(mesh);
  };
  return { a, b, add };
}

function release(mesh) {
  mesh.removeFromParent();
  mesh.material.map.dispose();
  mesh.material.dispose();
  mesh.geometry.dispose();
}

// Font lifetime matches the host's text rasterizer, including across levels.
// A panel may be authored before mounting, so face selection cannot depend on
// a particular scene. Load before drawing the first label.
let fontFamily = 'sans-serif';
let fontNumber = 0;
const registrations = new WeakMap();
async function register(bytes) {
  const host = globalThis.__tideHost;
  if (host?.native) {
    if (!host.registerFont?.(bytes)) throw Error('TIDE_FONT: expected a supported TTF or OTF');
    return;
  }
  if (!globalThis.FontFace || !globalThis.document?.fonts)
    throw Error('TIDE_FONT: this host has no font rasterizer');
  const family = 'TidePanel' + ++fontNumber;
  const face = await new FontFace(family, bytes).load();
  document.fonts.add(face);
  fontFamily = family + ', ' + fontFamily;
}

// Anchored panels scale uniformly, including when present() temporarily expands
// the native camera. A margin is a fraction of the shorter viewport dimension.
const panelAnchors = {
  'top-left': [0, 0],
  top: [0.5, 0],
  'top-right': [1, 0],
  left: [0, 0.5],
  center: [0.5, 0.5],
  right: [1, 0.5],
  'bottom-left': [0, 1],
  bottom: [0.5, 1],
  'bottom-right': [1, 1],
};

function placement({ anchor, x, y, width, height, margin }) {
  if (anchor === undefined) {
    if (margin !== undefined) throw TypeError('Expected an anchor for panel margins');
    const rect = { x: x ?? 0, y: y ?? 0, width: width ?? 1, height: height ?? 1 };
    checkBounds(rect.x, rect.y, rect.width, rect.height);
    return { rect };
  }
  if (
    typeof anchor !== 'string' ||
    !Object.hasOwn(panelAnchors, anchor) ||
    x !== undefined ||
    y !== undefined ||
    height !== undefined
  )
    throw TypeError('Expected a panel anchor and width without fixed bounds');
  if (!Number.isFinite(width) || width <= 0 || width > 1)
    throw RangeError('Expected a panel width in (0, 1]');
  const inset = margin === undefined ? 0 : margin;
  if (typeof inset !== 'number' && (!inset || typeof inset !== 'object' || Array.isArray(inset)))
    throw TypeError('Expected a panel margin or per-edge margins');
  const [left, right, top, bottom] = ['left', 'right', 'top', 'bottom'].map((edge) =>
    typeof inset === 'number' ? inset : inset[edge] === undefined ? 0 : inset[edge],
  );
  if (
    ![left, right, top, bottom].every((n) => Number.isFinite(n) && n >= 0) ||
    left + right >= 1 ||
    top + bottom >= 1
  )
    throw RangeError('Expected nonnegative margins leaving space for a panel');
  const [ax, ay] = panelAnchors[anchor];
  return { ax, ay, width, left, right, top, bottom };
}

function fitPanel(panel, mount, aspect) {
  const mx = Math.min(1, 1 / aspect),
    my = Math.min(1, aspect);
  const w = 1 - (mount.left + mount.right) * mx;
  const h = 1 - (mount.top + mount.bottom) * my;
  const slope = (aspect * panel.height) / panel.width;
  const width = Math.min(mount.width, w, h / slope);
  const height = width * slope;
  return {
    x: mount.left * mx + (w - width) * mount.ax,
    y: mount.top * my + (h - height) * mount.ay,
    width,
    height,
  };
}

export class GameUI {
  #release;
  constructor(release) {
    this.#release = release;
  }

  async registerFont(bytes) {
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength)
      throw TypeError('TIDE_FONT: expected non-empty Uint8Array font data');
    if (!registrations.has(bytes)) registrations.set(bytes, register(bytes));
    try {
      await registrations.get(bytes);
    } catch (error) {
      registrations.delete(bytes);
      throw error;
    }
  }

  #closed = false;
  dispose() {
    if (this.#closed) return;
    this.#closed = true;
    this.clear();
  }
  #labels = new Map();
  #panels = new Map();
  mount(panel, options = {}) {
    if (this.#closed) throw Error('UI disposed');
    if (!(panel instanceof GamePanel) || this.#panels.has(panel))
      throw TypeError('Expected an unmounted GamePanel');
    const mount = placement(options);
    this.#panels.set(panel, mount);
    return () => {
      if (this.#panels.get(panel) === mount) this.#unmount(panel, mount);
    };
  }
  bounds(panel) {
    const rect = this.#panels.get(panel)?.rect;
    return rect && { ...rect };
  }
  #unmount(panel, bounds) {
    this.#panels.delete(panel);
    bounds.removed = true;
    this.#release?.(bounds);
  }
  buttonAt(u, v) {
    let hit = null;
    for (const [panel, mount] of this.#panels) {
      if (!mount.rect) continue;
      const button = panel.buttonAt(u, v, mount.rect);
      if (button) hit = { action: button.action, hold: button.hold, mount };
    }
    return hit;
  }
  hit(u, v) {
    return this.buttonAt(u, v)?.action ?? null;
  }
  label(id, text, { anchor = 'top-left', color = 0xf7fbff, progress } = {}) {
    if (this.#closed) throw Error('UI disposed');
    if (
      typeof id !== 'string' ||
      !id ||
      typeof text !== 'string' ||
      !text.length ||
      text.length > 64 ||
      !anchors.includes(anchor) ||
      !Number.isInteger(color) ||
      color < 0 ||
      color > 0xffffff ||
      (progress !== undefined && (!Number.isFinite(progress) || progress < 0 || progress > 1))
    )
      throw TypeError(
        'Expected a label (1–64 characters), anchor, RGB color and optional 0–1 progress',
      );
    text = text.toUpperCase();
    let row = this.#labels.get(id);
    if (
      row?.text === text &&
      row.anchor === anchor &&
      row.color === color &&
      row.progress === progress
    )
      return;
    if (!row) {
      row = { mesh: plane() };
      this.#labels.set(id, row);
    }
    const image = draw(text, color, progress);
    const mat = row.mesh.material;
    if (mat.map?.image.width !== image.width || mat.map.image.height !== image.height) {
      mat.map?.dispose();
      mat.map = new DataTexture();
      mat.map.flipY = true;
      mat.map.colorSpace = SRGBColorSpace;
    }
    mat.map.image = image;
    mat.map.needsUpdate = true;
    Object.assign(row, { text, anchor, color, progress });
  }
  remove(id) {
    const row = this.#labels.get(id);
    if (!row) return;
    release(row.mesh);
    this.#labels.delete(id);
  }
  clear() {
    for (const [panel, bounds] of this.#panels) this.#unmount(panel, bounds);
    for (const key of this.#labels.keys()) this.remove(key);
  }
  snapshot() {
    return Object.fromEntries([...this.#labels].map(([id, row]) => [id, row.text]));
  }
  overlay(scene, camera) {
    if (!this.#labels.size && !this.#panels.size) return;
    // Mount every panel against the same camera state as the labels.
    // Never retain a view across draws, camera edits or render targets.
    const view = viewport(scene, camera);
    const { a, b, add } = view;
    const offsets = new Map();
    const attached = [];
    for (const { anchor, mesh } of this.#labels.values()) {
      const { width: w, height: h } = mesh.material.map.image;
      const side = anchor.startsWith('top');
      const u = Math.min((a.y - b.y) / 660, (b.x - a.x) / Math.max(560, (w + 48) * (side ? 2 : 1)));
      const offset = offsets.get(anchor) ?? 0;
      const x = side
        ? anchor === 'top-left'
          ? a.x + (24 + w / 2) * u
          : b.x - (24 + w / 2) * u
        : (a.x + b.x) / 2;
      const y =
        anchor === 'center'
          ? (a.y + b.y) / 2 - offset * u
          : anchor === 'bottom'
            ? b.y + (26 + h / 2 + offset) * u
            : a.y - (22 + h / 2 + offset) * u;
      offsets.set(anchor, offset + h + 7);
      add(mesh, x, y, w * u, h * u);
      attached.push(mesh);
    }
    const panels = [];
    const detach = () => {
      for (const remove of panels) remove();
      for (const mesh of attached) mesh.removeFromParent();
    };
    try {
      const aspect = Math.abs((b.x - a.x) / (a.y - b.y));
      for (const [panel, mount] of this.#panels) {
        const rect = mount.ax === undefined ? mount.rect : fitPanel(panel, mount, aspect);
        panels.push(panel.overlay(scene, camera, rect, view));
        mount.rect = rect;
      }
    } catch (error) {
      detach();
      throw error;
    }
    return detach;
  }
}

// One packed word per pixel so large fills stay in the runtime's typed array code.
const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
function rgba(rgb) {
  if (!Number.isInteger(rgb) || rgb < 0 || rgb > 0xffffff) throw RangeError('Expected RGB color');
  return littleEndian ? (rgb << 16) | (rgb & 0xff00) | (rgb >> 16) | 0xff000000 : (rgb << 8) | 0xff;
}

// The same monochrome coverage mask works over a transparent or a painted
// panel. A game can also run without a document (logic tests, native hosts).
function textMask(value, size, maxWidth) {
  const host = globalThis.__tideHost;
  if (host?.textMask) return host.textMask(value, size, maxWidth);
  const canvas = globalThis.document?.createElement?.('canvas');
  const ctx = canvas?.getContext?.('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const font = size + 'px ' + fontFamily;
  ctx.font = font;
  const width = Math.min(maxWidth, Math.ceil(ctx.measureText(value).width));
  if (width < 1) return null;
  const height = size + 2 * Math.ceil(size / 4);
  canvas.width = width;
  canvas.height = height;
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.fillText(value, 0, height / 2, maxWidth);
  return ctx.getImageData(0, 0, width, height);
}

function checkBounds(x, y, width, height) {
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0)
    throw RangeError('Expected positive panel bounds');
}

// A repaint can change hits without changing a single pixel. Compare the
// completed image, including alpha. Native typed arrays are borrowed in place.
function pixelPatch(before, after, stride) {
  let x = stride, right = 0, y = after.length / stride, bottom = 0;
  for (let start = 0; start < after.length; start += stride) {
    let left = 0;
    while (left < stride && before[start + left] === after[start + left]) left++;
    if (left === stride) continue;
    let end = stride;
    while (end > right && end > left + 1 && before[start + end - 1] === after[start + end - 1]) end--;
    x = Math.min(x, left);
    right = Math.max(right, end);
    y = Math.min(y, start / stride);
    bottom = start / stride + 1;
  }
  if (!bottom) return null;
  const width = right - x;
  const count = width * (bottom - y);
  if (count === after.length) return {}; // full upload
  const pixels = new Uint32Array(count);
  for (let row = y; row < bottom; row++) {
    const start = row * stride + x;
    pixels.set(after.subarray(start, start + width), (row - y) * width);
  }
  return { x, y, width, pixels };
}

// One revision of an owned DataTexture. Renderers missing that exact base
// revision can always upload the current public image instead.
const rgbaPatch = Symbol.for('tide3d.rgbaPatch');

export class GamePanel {
  #previous;
  #same = false;
  #mesh;
  #pixels;
  #buttons = [];
  #dirty = true;
  constructor(width, height) {
    if (![width, height].every((n) => Number.isInteger(n) && n >= 1 && n <= 4096))
      throw RangeError('Expected panel dimensions in [1, 4096]');
    this.#mesh = plane();
    this.#pixels = new Uint32Array(width * height);
    const map = new DataTexture(new Uint8Array(this.#pixels.buffer), width, height);
    map.flipY = true;
    map.colorSpace = SRGBColorSpace;
    this.#mesh.material.map = map;
  }
  get width() {
    return this.#mesh.material.map.image.width;
  }
  get height() {
    return this.#mesh.material.map.image.height;
  }
  // Snapshot only repainted panels. Never double the storage for large
  // surfaces. Keep the public DataTexture and its backing buffer stable.
  #beginPaint() {
    if (!this.#same && this.#pixels.byteLength <= 1024 * 1024) {
      if (this.#previous) this.#previous.set(this.#pixels);
      else this.#previous = this.#pixels.slice();
    }
    this.#dirty = true;
  }
  clear() {
    if (!this.#dirty) this.#beginPaint();
    this.#buttons.length = 0;
    this.#pixels.fill(0);
    return this;
  }
  #fill(x, y, w, h, word) {
    const stride = this.width;
    const left = Math.max(0, x);
    const right = Math.min(stride, x + w);
    if (left >= right) return;
    const bottom = Math.min(this.height, y + h);
    if (!this.#dirty) this.#beginPaint();
    for (let j = Math.max(0, y); j < bottom; j++)
      this.#pixels.fill(word, j * stride + left, j * stride + right);
  }
  rect(x, y, width, height, color) {
    if (![x, y, width, height].every(Number.isFinite)) throw RangeError('Expected finite bounds');
    this.#fill(Math.round(x), Math.round(y), Math.round(width), Math.round(height), rgba(color));
    return this;
  }
  image({ data, width, height }, x, y) {
    if (
      ![width, height].every((n) => Number.isInteger(n) && n > 0) ||
      !(data instanceof Uint8Array || data instanceof Uint8ClampedArray) ||
      data.length !== width * height * 4 ||
      ![x, y].every(Number.isFinite)
    )
      throw TypeError('Expected RGBA8 pixels, dimensions and a finite position');
    x = Math.round(x);
    y = Math.round(y);
    const left = Math.max(0, -x);
    const right = Math.min(width, this.width - x);
    const bottom = Math.min(height, this.height - y);
    if (left >= right || bottom <= Math.max(0, -y)) return this;
    if (!this.#dirty) this.#beginPaint();
    const pixels = this.#mesh.material.map.image.data;
    for (let j = Math.max(0, -y); j < bottom; j++) {
      const offset = 4 * j * width;
      pixels.set(
        data.subarray(offset + left * 4, offset + right * 4),
        4 * ((y + j) * this.width + x + left),
      );
    }
    return this;
  }
  #stamp({ data, width, height }, x, y, color) {
    if (!this.#dirty) this.#beginPaint();
    const pixels = this.#mesh.material.map.image.data;
    const rgb = [color >> 16, (color >> 8) & 255, color & 255];
    const right = Math.min(width, this.width - x);
    const bottom = Math.min(height, this.height - y);
    for (let j = Math.max(0, -y); j < bottom; j++) {
      for (let i = Math.max(0, -x); i < right; i++) {
        const src = data[4 * (j * width + i) + 3];
        if (!src) continue;
        const k = 4 * ((y + j) * this.width + x + i);
        const dst = (pixels[k + 3] * (255 - src)) / 255;
        for (let c = 0; c < 3; c++)
          pixels[k + c] = Math.round((rgb[c] * src + pixels[k + c] * dst) / (src + dst));
        pixels[k + 3] = Math.round(src + dst);
      }
    }
    return this;
  }
  text(
    value,
    x,
    y,
    {
      color = 0xffffff,
      scale = 2,
      gap = scale,
      italic = false,
      align = 'left',
      size,
      maxWidth,
    } = {},
  ) {
    if (
      typeof value !== 'string' ||
      !['left', 'center', 'right'].includes(align) ||
      (size !== undefined && (!Number.isInteger(size) || size < 1 || size > 512)) ||
      (maxWidth !== undefined && (!Number.isFinite(maxWidth) || maxWidth < 1)) ||
      ![x, y].every(Number.isFinite) ||
      !Number.isInteger(scale) ||
      scale < 1 ||
      scale > 128 ||
      !Number.isInteger(gap) ||
      gap < 0
    )
      throw RangeError('Invalid text, position or style');
    const word = rgba(color);
    if (!value) return this;
    const offset = align === 'center' ? 0.5 : align === 'right' ? 1 : 0;
    if (size !== undefined) {
      const mask = textMask(value, size, Math.min(this.width, Math.floor(maxWidth ?? this.width)));
      if (mask)
        return this.#stamp(
          mask,
          Math.round(x - offset * mask.width),
          Math.round(y - (mask.height - size) / 2),
          color,
        );
      scale = Math.max(1, Math.floor(size / 7));
      gap = scale;
    }
    const letters = [...value.toUpperCase()];
    const count =
      maxWidth === undefined
        ? letters.length
        : Math.min(letters.length, Math.floor((maxWidth + gap) / (5 * scale + gap)));
    x = Math.round(x - offset * (count * (5 * scale + gap) - gap));
    y = Math.round(y);
    // One native operation per bitmap line. Keep the same atlas, clipping,
    // backing storage and synchronous reads as the ordinary pixel path.
    const raster = globalThis.__tideHost?.panelText;
    if (
      raster && count && count <= 4096 && Math.abs(x) <= 65536 && Math.abs(y) <= 65536 &&
      gap <= 65536 && this.#pixels.byteLength <= 1024 * 1024
    ) {
      const bits = new Uint8Array(5 * count);
      for (let i = 0; i < count; i++)
        bits.set(columns[alphabet.indexOf(letters[i])] ?? columns[alphabet.indexOf('?')], i * 5);
      const line = new Int32Array([this.width, x, y, scale, gap, +!!italic, word]);
      const rows = raster(this.#pixels, line, bits);
      if (rows.length) {
        if (!this.#dirty) this.#beginPaint();
        this.#pixels.set(rows, Math.max(0, y) * this.width);
      }
      return this;
    }
    for (let k = 0; k < count; k++) {
      if (x >= this.width) break;
      const c = letters[k];
      const bits = columns[alphabet.indexOf(c)] ?? columns[alphabet.indexOf('?')];
      for (let j = 0; j < 7; j++) {
        const skew = italic ? Math.round(((6 - j) * scale) / 4) : 0;
        for (let i = 0; i < 5; i++)
          if (bits[i] & (1 << j))
            this.#fill(x + i * scale + skew, y + j * scale, scale, scale, word);
      }
      x += 5 * scale + gap;
    }
    return this;
  }
  button(action, x, y, width, height, style) {
    if (
      typeof action !== 'string' ||
      !action ||
      ![x, y, width, height].every(Number.isFinite) ||
      width <= 0 ||
      height <= 0
    )
      throw TypeError('Expected an action and a positive button area');
    const { label, background, hold = false, ...text } = style ?? {};
    if (typeof hold !== 'boolean') throw TypeError('Expected a boolean hold');
    if (background !== undefined) this.rect(x, y, width, height, background);
    if (label !== undefined) {
      const line = text.size ?? (text.scale ?? 2) * 7;
      this.text(label, x + width / 2, y + (height - line) / 2, {
        ...text,
        align: 'center',
        maxWidth: width,
      });
    }
    this.#buttons.push({ action, x, y, width, height, hold });
    return this;
  }
  #button(x, y) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return null;
    for (let i = this.#buttons.length - 1; i >= 0; i--) {
      const b = this.#buttons[i];
      if (x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height) return b;
    }
    return null;
  }
  hit(x, y) {
    return this.#button(x, y)?.action ?? null;
  }
  buttonAt(u, v, { x = 0, y = 0, width = 1, height = 1 } = {}) {
    checkBounds(x, y, width, height);
    if (u < 0 || v < 0 || u >= 1 || v >= 1) return null;
    return this.#button(((u - x) * this.width) / width, ((v - y) * this.height) / height);
  }
  hitViewport(u, v, bounds) {
    return this.buttonAt(u, v, bounds)?.action ?? null;
  }
  overlay(scene, camera, { x = 0, y = 0, width = 1, height = 1 } = {}, view) {
    if (!this.#pixels) throw Error('Panel disposed');
    checkBounds(x, y, width, height);
    const { a, b, add } = view ?? viewport(scene, camera);
    const w = b.x - a.x,
      h = a.y - b.y;
    const mesh = this.#mesh;
    if (this.#dirty) {
      const map = mesh.material.map;
      const diff = globalThis.__tideHost?.pixelPatch ?? pixelPatch;
      const patch = this.#previous && diff(this.#previous, this.#pixels, map.image.width);
      this.#same = !!this.#previous && patch == null;
      if (!this.#same) {
        map.needsUpdate = true;
        map[rgbaPatch] = patch?.pixels
          ? { ...patch, version: map.source.version, image: map.image }
          : null;
      }
      this.#dirty = false;
    }
    add(mesh, a.x + (x + width / 2) * w, a.y - (y + height / 2) * h, width * w, height * h);
    return () => mesh.removeFromParent();
  }
  dispose() {
    if (!this.#pixels) return;
    release(this.#mesh);
    this.#mesh.material.map.image.data = null;
    this.#mesh.material.map[rgbaPatch] = null;
    this.#pixels = this.#previous = null;
    this.#buttons.length = 0;
  }
}
