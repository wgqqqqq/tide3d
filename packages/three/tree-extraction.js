// A view owns only the reference arrays returned by the native tree. Keep
// subscriptions weak in the opposite direction: a retained Layers object
// must not keep a previous owner or its scene alive.
import { Layers } from './three.core.js';

const test = Layers.prototype.test;
const subscribers = new WeakMap();
const mask = Symbol('mask');
const noFlags = new Uint8Array();
const noEdits = new Uint32Array();

function changed(layers) {
  const links = subscribers.get(layers);
  if (!links) return;
  for (const ref of links) {
    const token = ref.deref();
    if (!token?.owner.nodes) links.delete(ref);
    else token.owner.view?.dirty.add(token.slot);
  }
}

const descriptor = {
  enumerable: true,
  configurable: true,
  get() {
    return this[mask];
  },
  set(value) {
    if (Object.is(this[mask], value)) return;
    this[mask] = value;
    changed(this);
  },
};

export function installMask(layers, value) {
  Object.defineProperty(layers, mask, { writable: true, value });
  Object.defineProperty(layers, 'mask', descriptor);
}

export function replaceLayers(previous, token) {
  if (!token.owner.view) return;
  subscribers.get(previous)?.delete(token.link);
  token.owner.view.dirty.add(token.slot);
}

// A direct assignment of an instance-specific test must opt out even if
// no mask changed. Keep unmodified instances on their inherited method.
function inheritedTest() {
  return test;
}

export function watchLayerOverrides() {
  if (Layers.prototype.test !== test) return;
  Object.defineProperty(Layers.prototype, 'test', {
    configurable: true,
    get: inheritedTest,
    set(value) {
      Object.defineProperty(this, 'test', {
        configurable: true,
        enumerable: this !== Layers.prototype,
        writable: true,
        value,
      });
      changed(this);
    },
  });
}

// r188 marks node classes with own boolean data fields. A dynamic type
// getter (including inherited ones) must run at its public traversal point.
const tags = ['isSky', 'isLight', 'isMesh', 'isLine', 'isPoints', 'isSprite'];
function kindOf(node) {
  for (const name of tags) {
    if (!(name in node)) continue;
    const tag = Object.getOwnPropertyDescriptor(node, name);
    if (typeof tag?.value !== 'boolean') return -1;
    if (!tag.value) continue;
    if (name === 'isSky') {
      const method =
        Object.getOwnPropertyDescriptor(node, 'tideAtmosphere') ??
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'tideAtmosphere');
      return typeof method?.value === 'function' ? 3 : -1;
    }
    return name === 'isLight' ? 2 : 1;
  }
  return 0;
}

function observe(node, epoch) {
  const layers = node.layers;
  if (
    !layers ||
    Object.getPrototypeOf(layers) !== Layers.prototype ||
    Object.hasOwn(layers, 'test')
  )
    return false;
  const field = Object.getOwnPropertyDescriptor(layers, 'mask');
  if (field?.get !== descriptor.get || field.set !== descriptor.set) {
    if (
      !field?.configurable ||
      !field.writable ||
      !field.enumerable ||
      !Object.isExtensible(layers)
    )
      return false;
    installMask(layers, field.value);
  }
  if (typeof layers.mask !== 'number') return false;
  const token = node.__tideHandle;
  let links = subscribers.get(layers);
  if (!links) subscribers.set(layers, (links = new Set()));
  else {
    if (links.has(token.link)) return true;
    // Sweep once per bind, even if many objects share the same Layers.
    if (links.epoch !== epoch)
      for (const ref of links) if (!ref.deref()?.owner.nodes) links.delete(ref);
  }
  links.epoch = epoch;
  links.add((token.link ??= new WeakRef(token)));
  return true;
}

// Candidate indices refer to the previous order. Concatenate unchanged
// intervals once instead of shifting a large suffix for every insertion.
// The native packet limits the number of pieces, independent of scene size.
// Parallel batch lists use null for newly admitted (live) draws.
export function editCandidates(previous, changes, nodes) {
  const parts = [];
  let from = 0;
  for (let i = 0; i < changes.length; i += 2) {
    const index = changes[i],
      word = changes[i + 1];
    if (from < index) parts.push(previous.slice(from, index));
    if (word & 1) parts.push([nodes ? nodes[word >>> 1] : null]);
    from = index + (word & 1 ? 0 : 1);
  }
  if (from < previous.length) parts.push(previous.slice(from));
  return [].concat(...parts);
}

export class SceneSelection {
  dirty = new Set();
  #epoch = {};
  #view;
  #topology = {};
  #mask;

  collect(tree, owner, camera, counters, layersGetter) {
    if (
      typeof WeakRef !== 'function' ||
      Object.getOwnPropertyDescriptor(Layers.prototype, 'test')?.get !== inheritedTest
    )
      return null;
    const cameraLayers = Object.getOwnPropertyDescriptor(camera, 'layers');
    if (cameraLayers?.get !== layersGetter && !cameraLayers?.value) return null;
    const eye = camera.layers;
    if (!eye) return null;
    const field = Object.getOwnPropertyDescriptor(eye, 'mask');
    const cameraMask = field?.get === descriptor.get ? eye.mask : field?.value;
    if (typeof cameraMask !== 'number') return null;
    const { nodes, visChanges } = owner;
    const dirty = this.dirty;
    let view = this.#view;
    if (view) view.changes = view.previous = undefined;
    if (!view || visChanges.size || dirty.size || this.#mask !== cameraMask >>> 0) {
      let flags = noFlags,
        layers = noEdits,
        edits = noEdits;
      if (!view) {
        // r188 type tags describe the class. They are recorded once for
        // this topology, independent of the current camera or visibility.
        flags = new Uint8Array(nodes.length);
        layers = new Uint32Array(nodes.length);
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i];
          if (!observe(node, this.#epoch)) return null;
          const kind = kindOf(node);
          if (kind < 0) return null;
          flags[i] = (kind << 1) | (node.visible === false ? 0 : 1);
          layers[i] = node.layers.mask;
        }
      } else {
        if (dirty.size) {
          layers = new Uint32Array(dirty.size * 2);
          let i = 0;
          for (const slot of dirty) {
            const node = nodes[slot];
            if (!observe(node, this.#epoch)) return null;
            layers[i++] = slot;
            layers[i++] = node.layers.mask;
          }
        }
        if (visChanges.size) {
          edits = new Uint32Array(visChanges.size);
          let i = 0;
          for (const slot of visChanges)
            edits[i++] = (slot << 1) | (nodes[slot].visible === false ? 0 : 1);
        }
      }
      if (!owner.nodes) return null;
      const result = tree.collect(nodes, flags, edits, layers, cameraMask >>> 0, true);
      counters.extractionBytes = flags.byteLength + layers.byteLength + edits.byteLength;
      counters.extractionLayerEdits = view ? dirty.size : 0;
      counters.extractionEdits = edits.length + counters.extractionLayerEdits;
      counters.transferBytes += counters.extractionBytes;
      counters.transferCalls++;
      if (result.objects) {
        view = this.#view = result;
        view.topology = this.#topology;
        counters.extractionMapped = view.objects.length + view.lights.length + view.skies;
      } else {
        view.visited = result.visited;
        view.candidates = result.candidates;
        if (result.changes) {
          const changes = result.changes;
          view.previous = view.objects;
          view.objects = editCandidates(view.previous, changes, nodes);
          view.changes = changes;
          for (let i = 1; i < changes.length; i += 2) counters.extractionMapped += changes[i] & 1;
          counters.extractionChanges = changes.length / 2;
          counters.extractionBytes += changes.byteLength;
          counters.transferBytes += changes.byteLength;
        } else counters.extractionReuses++;
      }
      this.#mask = cameraMask >>> 0;
      visChanges.clear();
      dirty.clear();
    } else counters.extractionReuses++;
    if (view.skies > 1) return null; // Preserve the SDK's duplicate-sky error.
    counters.extractionPasses++;
    counters.extractionCandidates = view.candidates;
    counters.nodesVisited = view.visited;
    return view;
  }
}
