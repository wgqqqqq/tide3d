// Synchronous subset for procedural textures. Coordinates and styles flow to
// tiny-skia via a JS-owned surface. No renderer, browser or network dependency.
const identity = [1, 0, 0, 1, 0, 0];
const multiply = ([a, b, c, d, e, f], [g, h, i, j, k, l]) => [
  a * g + c * h,
  b * g + d * h,
  a * i + c * j,
  b * i + d * j,
  a * k + c * l + e,
  b * k + d * l + f,
];
const TAU = Math.PI * 2;

class Gradient {
  stops = [];
  constructor(points) {
    this.points = points;
  }
  addColorStop(offset, color) {
    if (!(offset >= 0 && offset <= 1)) throw new RangeError('Color stop out of range');
    this.stops.push([offset, color]);
  }
}

class Path2D {
  constructor(data = '') {
    this.d = data instanceof Path2D ? data.d : String(data);
  }
  moveTo(x, y) {
    this.d += 'M' + x + ' ' + y;
  }
  lineTo(x, y) {
    this.d += (this.d ? 'L' : 'M') + x + ' ' + y;
  }
  closePath() {
    if (this.d) this.d += 'Z';
  }
  quadraticCurveTo(...p) {
    if (!this.d) this.moveTo(...p);
    this.d += 'Q' + p.join(' ');
  }
  bezierCurveTo(...p) {
    if (!this.d) this.moveTo(...p);
    this.d += 'C' + p.join(' ');
  }
  rect(x, y, w, h) {
    this.moveTo(x, y);
    this.d += 'h' + w + 'v' + h + 'h' + -w + 'Z';
  }
  roundRect(x, y, w, h, r = 0) {
    const radius = Math.max(0, Math.min(Array.isArray(r) ? r[0] : r, w / 2, h / 2));
    this.moveTo(x + radius, y);
    for (const [cx, cy, sx, sy] of [
      [x + w, y, 0, 1],
      [x + w, y + h, -1, 0],
      [x, y + h, 0, -1],
      [x, y, 1, 0],
    ]) {
      this.lineTo(cx - sy * radius, cy + sx * radius);
      this.quadraticCurveTo(cx, cy, cx + sx * radius, cy + sy * radius);
    }
    this.closePath();
  }
  arc(x, y, r, start, end, ccw = false) {
    this.ellipse(x, y, r, r, 0, start, end, ccw);
  }
  ellipse(x, y, rx, ry, rotation, start, end, ccw = false) {
    const c = Math.cos(rotation),
      s = Math.sin(rotation);
    const point = (t) => [
      x + rx * Math.cos(t) * c - ry * Math.sin(t) * s,
      y + rx * Math.cos(t) * s + ry * Math.sin(t) * c,
    ];
    this.lineTo(...point(start));
    let length = Math.min(TAU, (ccw ? -1 : 1) * (end - start));
    if (length < 0) length = ((length % TAU) + TAU) % TAU;
    const steps = Math.ceil(length / Math.PI);
    for (let i = 1; i <= steps; i++) {
      this.d +=
        'A' +
        [
          rx,
          ry,
          (rotation * 360) / TAU,
          0,
          ccw ? 0 : 1,
          ...point(start + ((ccw ? -1 : 1) * length * i) / steps),
        ].join(' ');
    }
  }
}

const initial = {
  matrix: identity,
  fillStyle: '#000',
  strokeStyle: '#000',
  font: '10px sans-serif',
  textAlign: 'start',
  textBaseline: 'alphabetic',
  globalAlpha: 1,
  globalCompositeOperation: 'source-over',
  lineWidth: 1,
  lineJoin: 'miter',
  lineCap: 'butt',
  dash: [],
  depth: 0,
};
class Context extends Path2D {
  stack = [];
  constructor(canvas) {
    super();
    this.canvas = canvas;
    this.reset();
  }
  reset() {
    this.stack.length = 0;
    this.d = '';
    Object.assign(this, initial);
    this.surface = __native.canvas(this.canvas.width, this.canvas.height);
    this.cache = null;
  }
  save() {
    this.stack.push(Object.fromEntries(Object.keys(initial).map((k) => [k, this[k]])));
  }
  restore() {
    if (this.stack.length) Object.assign(this, this.stack.pop());
  }
  setLineDash(d) {
    this.dash = d.length % 2 ? [...d, ...d] : d.slice();
  }
  getLineDash() {
    return this.dash.slice();
  }
  translate(x, y) {
    this.transform(1, 0, 0, 1, x, y);
  }
  scale(x, y) {
    this.transform(x, 0, 0, y, 0, 0);
  }
  rotate(t) {
    const c = Math.cos(t),
      s = Math.sin(t);
    this.transform(c, s, -s, c, 0, 0);
  }
  transform(...t) {
    this.matrix = multiply(this.matrix, t);
  }
  setTransform(...t) {
    this.matrix = t.length ? t : identity;
  }
  resetTransform() {
    this.matrix = identity;
  }
  createLinearGradient(...p) {
    return new Gradient(p);
  }
  createRadialGradient(...p) {
    return new Gradient(p);
  }
  beginPath() {
    this.d = '';
  }
  draw(op, shape) {
    const stroke = op === 'stroke';
    this.cache = null;
    return this.surface.draw(
      JSON.stringify({
        op,
        ...shape,
        depth: this.depth,
        matrix: this.matrix,
        style: stroke ? this.strokeStyle : this.fillStyle,
        alpha: this.globalAlpha,
        composite: this.globalCompositeOperation,
        ...(stroke
          ? { lineWidth: this.lineWidth, join: this.lineJoin, cap: this.lineCap, dash: this.dash }
          : {}),
      }),
    );
  }
  path(op, p, rule) {
    this.draw(op, {
      d: p instanceof Path2D ? p.d : this.d,
      evenOdd: rule === 'evenodd' || p === 'evenodd',
    });
  }
  clip(p, rule) {
    this.path('clip', p, rule);
    this.depth++;
  }
  fill(p, rule) {
    this.path('fill', p, rule);
  }
  stroke(p) {
    this.path('stroke', p);
  }
  rectangle(op, x, y, w, h) {
    this.draw(op, { rect: [Math.min(x, x + w), Math.min(y, y + h), Math.abs(w), Math.abs(h)] });
  }
  fillRect(x, y, w, h) {
    if (
      !this.surface.solid ||
      this.globalCompositeOperation !== 'source-over' ||
      typeof this.fillStyle !== 'string'
    ) {
      this.rectangle('fill', x, y, w, h);
      return;
    }
    this.cache = null;
    const p = (this.rectData ??= new Float32Array(12));
    p.set(this.matrix);
    p[6] = Math.min(x, x + w);
    p[7] = Math.min(y, y + h);
    p[8] = Math.abs(w);
    p[9] = Math.abs(h);
    p[10] = this.globalAlpha;
    p[11] = this.depth;
    this.surface.solid(p, this.fillStyle);
  }
  clearRect(...a) {
    this.rectangle('clear', ...a);
  }
  strokeRect(...a) {
    this.rectangle('stroke', ...a);
  }
  text(op, str, x = 0, y = 0, maxWidth) {
    const px = this.font.match(/([\d.]+)px/i);
    const size = Number(px?.[1]) || 10;
    const prefix = px ? this.font.slice(0, px.index) : '';
    const token = prefix.match(/\b(bold|bolder|[1-9]\d{2}|1000)\b/i)?.[1];
    const weight = token ? Number(token) || 700 : 400;
    const family = px
      ? this.font
          .slice(px.index + px[0].length)
          .replace(/^\s*\/\s*\S+/, '')
          .split(',')[0]
          .trim()
          .replace(/^['"]|['"]$/g, '')
          .toLowerCase()
      : '';
    return this.draw(op, {
      text: [String(str), x, y, size, this.textAlign, this.textBaseline, maxWidth, family, weight],
    });
  }
  fillText(...a) {
    this.text('fill', ...a);
  }
  strokeText(...a) {
    this.text('stroke', ...a);
  }
  measureText(str) {
    return { width: this.text('measure', str) };
  }
  get pixels() {
    return (this.cache ??= this.surface.read(0, 0, this.canvas.width, this.canvas.height));
  }
  drawImage(img, ...p) {
    const width = img.width,
      height = img.height;
    const crop = p.length === 8 ? p.splice(0, 4) : undefined;
    const [x, y, w = width, h = height] = p;
    const matrix = multiply(this.matrix, [
      w / (crop?.[2] ?? width),
      0,
      0,
      h / (crop?.[3] ?? height),
      x,
      y,
    ]);
    const params = JSON.stringify({ crop, matrix, alpha: this.globalAlpha, depth: this.depth });
    if (this.surface.blit && img instanceof HTMLCanvasElement)
      this.surface.blit(img.getContext('2d').surface.id, params);
    else this.surface.write(img.data, width, height, params);
    this.cache = null;
  }
  createImageData(width, height) {
    return { width, height, data: new Uint8ClampedArray(width * height * 4) };
  }
  getImageData(x, y, width, height) {
    const pixels = this.surface.read(x, y, width, height);
    return {
      width,
      height,
      data: new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, pixels.byteLength),
    };
  }
  putImageData({ data, width, height }, x, y) {
    this.surface.write(
      new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
      width,
      height,
      JSON.stringify({ matrix: [1, 0, 0, 1, x, y], alpha: 1, raw: true }),
    );
    this.cache = null;
  }
}

export function bindCanvas(Canvas) {
  globalThis.Path2D = Path2D;
  globalThis.CanvasRenderingContext2D = Context;
  const prototype = Canvas.prototype;
  const contexts = new WeakMap();
  // Skip the JS pixel snapshot only for the host's own, unmodified canvas.
  // Once a caller has requested .data it may have changed its contents.
  if (globalThis.__tideHost) {
    const lookup = (image) => {
      const ctx = contexts.get(image);
      if (
        !ctx ||
        ctx.cache ||
        Object.hasOwn(image, 'data') ||
        Object.getPrototypeOf(image) !== prototype ||
        Object.getOwnPropertyDescriptor(prototype, 'data')?.get !== readPixels
      )
        return null;
      return ctx.surface.id;
    };
    globalThis.__tideHost.canvasSource = lookup;
  }
  function readPixels() {
    return this.getContext('2d').pixels;
  }
  for (const key of ['width', 'height']) {
    const fallback = key === 'width' ? 300 : 150;
    Object.defineProperty(prototype, key, {
      configurable: true,
      get() {
        return this.hasAttribute(key) ? Number(this.getAttribute(key)) : fallback;
      },
      set(v) {
        this.setAttribute(key, v);
        contexts.get(this)?.reset();
      },
    });
  }
  prototype.getContext = function (type) {
    if (type !== '2d') return null;
    if (!contexts.has(this)) contexts.set(this, new Context(this));
    return contexts.get(this);
  };
  Object.defineProperty(prototype, 'data', {
    configurable: true,
    get: readPixels,
  });
}
