// Supplemental portability trial only. Install the existing Canvas2D extension
// before evaluating the sealed entry, without modifying the base host or SDK.
import 'three/webgpu';
import { bindCanvas } from '../../native/canvas.js';

const create = document.createElement.bind(document);
class Canvas extends create('canvas').constructor {
  attributes = new Map();
  constructor() {
    super();
    delete this.width;
    delete this.height;
  }
  hasAttribute(key) {
    return this.attributes.has(key);
  }
  getAttribute(key) {
    return this.attributes.get(key) ?? null;
  }
  setAttribute(key, value) {
    this.attributes.set(key, String(value));
  }
}
bindCanvas(Canvas);
if (!globalThis.__native.panelFont()) throw Error('No local font for canvas labels');
document.createElement = (tag) => (tag === 'canvas' ? new Canvas() : create(tag));

// Only JSON saves. An empty value acts as a tombstone for removeItem.
const store = globalThis.__tideStorage;
globalThis.localStorage = {
  getItem: (key) => store.getItem(key) || null,
  setItem: (key, value) => store.setItem(key, value),
  removeItem: (key) => store.setItem(key, ''),
};

// Cover line → arcTo joins in the test-only host. Use the same circle
// tangents as a 2D canvas. Reject unsupported preceding curve segments.
const proto = CanvasRenderingContext2D.prototype;
proto.arcTo = function (x, y, endX, endY, radius) {
  if (!this.d) return this.moveTo(x, y);
  const last = this.d.match(/[ML]([^ ]+) ([0-9.e+-]+)$/);
  if (!last) throw Error('arcTo requires a preceding line');
  const a = Math.atan2(last[2] - y, last[1] - x);
  const b = Math.atan2(endY - y, endX - x);
  const turn = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  if (!radius || Math.abs(Math.sin(turn)) < 1e-9) return this.lineTo(x, y);
  const span = radius / Math.tan(Math.abs(turn) / 2);
  this.lineTo(x + span * Math.cos(a), y + span * Math.sin(a));
  const normal = a + (Math.sign(turn) * Math.PI) / 2;
  this.arc(
    x + span * Math.cos(a) + radius * Math.cos(normal),
    y + span * Math.sin(a) + radius * Math.sin(normal),
    radius,
    normal + Math.PI,
    normal + Math.PI + turn - Math.sign(turn) * Math.PI,
    turn > 0,
  );
};
