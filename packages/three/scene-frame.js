// A plan holds only the ordinary parts of one visible object sequence.
// Preserve first material occurrence and source order across live draws.
// All camera, light, GPU resource and deferred draw work remains live.
import { Frustum, DoubleSide } from './three.core.js';
import { watchDraw } from './scene-guard.js';
import { editCandidates } from './tree-extraction.js';
import { reversesWinding } from './transparent-order.js';
import { writePlanes } from './visibility.js';

const empty = new Float64Array(0);
const minimum = 16;
// Cap partial replay work as well as the number of spread arguments.
const spanLimit = 128;

function ordinary(batch) {
  return (
    batch?.frameRow &&
    !batch.white &&
    !batch.screen &&
    !batch.shade &&
    !batch.override &&
    !batch.surface &&
    batch.worldDraw &&
    batch.state === batch.worldDraw
  );
}

function signatureFor(signatures, batch) {
  let signature = signatures.get(batch);
  if (!signature) signatures.set(batch, (signature = { length: 0, ticket: {} }));
  return signature;
}

// One operation per distinct batch in a contiguous span. A live mesh between
// spans can join the same batch; append in the same order as full traversal.
function append(span, batch, object, signature) {
  let run = span.batches.get(batch);
  if (!run) {
    run = { batch, objects: [], owners: new Set(), signature };
    span.batches.set(batch, run);
  }
  run.objects.push(object);
  run.owners.add(object.material);
}

// Keep the first occurrence order without retaining the construction map
// or allocating an iterator for each repeated span.
function finishSpan(span) {
  span.runs = [...span.batches.values()];
  span.batches = null;
  return span;
}

// Split only the affected spans around live rows. The original candidate
// indices (including gaps for unsupported draws) preserve material order.
// Repacking reads cached classifications and never recomputes a material.
function pack(plan, start, end) {
  if (start === end) {
    plan.spans[start] = null;
    return;
  }
  const span = { batches: new Map(), count: end - start, hidden: 0 };
  for (let i = start; i < end; i++) {
    const batch = plan.batches[i];
    if (!span.standard && plan.objects[i].material.isMeshStandardMaterial)
      span.standard = plan.objects[i];
    if (batch) append(span, batch, plan.objects[i], plan.signatures.get(batch));
    else span.hidden++;
  }
  plan.spans[start] = finishSpan(span);
}

// Keep native member indices stable across edits to the JS candidate list.
// Each range maps one contiguous interval of those indices to the current
// object order. Newly admitted objects take the live path, including objects
// returning after their last GPU batch may have been released.
function moveCandidates(plan, objects, changes) {
  const ranges = [],
    spans = [],
    probes = [];
  const old = plan.ranges;
  let current = 0,
    cursor = 0,
    offset = 0,
    kept = 0;
  function keepUntil(stop) {
    while (current < old.length) {
      const range = old[current];
      const { start, first, count } = range;
      if (start >= stop) break;
      const from = Math.max(cursor, start);
      const to = Math.min(stop, start + count);
      if (from < to) {
        const next = from + offset;
        const size = to - from;
        ranges.push({ start: next, first: first + from - start, count: size });
        if (size === count) spans[next] = plan.spans[start];
        kept += size;
      }
      if (to < start + count) break;
      current++;
    }
  }
  for (let i = 0; i < changes.length; i += 2) {
    const index = changes[i];
    const insert = changes[i + 1] & 1;
    keepUntil(index);
    cursor = insert ? index : index + 1;
    offset += insert ? 1 : -1;
  }
  keepUntil(plan.objects.length);
  // Limit cumulative fragmentation, not just the latest edit packet.
  const lost = plan.members - kept;
  const live = objects.length - kept;
  const budget = Math.min(256, plan.members / 4);
  if (lost + Math.max(0, live - plan.live) > budget || ranges.length > plan.initialRanges + budget)
    return false;

  for (let i = 0; i < changes.length; i += 2)
    if (!(changes[i + 1] & 1)) forgetBatch(plan, changes[i]);
  plan.batches = editCandidates(plan.batches, changes);
  Object.assign(plan, { objects, ranges, spans, probes, mask: null });
  let standard = false,
    at = 0;
  for (const { start, count } of ranges) {
    while (at < start) probes.push(objects[at++]);
    if (!spans[start]) pack(plan, start, start + count);
    if (!standard && spans[start].standard) {
      probes.push(spans[start].standard);
      standard = true;
    }
    at = start + count;
  }
  while (at < objects.length) probes.push(objects[at++]);
  return true;
}

// Use native member indices for the reverse color lookup. A shared color
// can affect multiple materials and be edited more than once before draw.
function recordColor(colors, color, member) {
  let record = colors.get(color);
  if (!record) {
    const { r, g, b } = color;
    colors.set(color, (record = { r, g, b, members: [] }));
  }
  record.members.push(member);
}

// Color.setHex writes sRGB channels before converting them in place. Check
// the final linear values only for colors that notified us, once per view.
// Keep indices in the native layout until candidate edits have been applied.
function changedColors(plan, colors, volatile) {
  if (!plan) return false;
  let changed;
  for (const color of colors) {
    const record = plan.colors.get(color);
    if (!record) continue;
    const { r, g, b } = color;
    if (record.r === r && record.g === g && record.b === b) continue;
    record.r = r;
    record.g = g;
    record.b = b;
    (changed ??= []).push(color);
  }
  colors.clear();
  if (!changed) return true;
  const dirty = (plan.colorEdits ??= new Set());
  const limit = Math.min(256, plan.members / 4);
  for (const color of changed) {
    for (const member of plan.colors.get(color).members) {
      dirty.add(member);
      // Bound work for dense animation without penalizing unrelated writes.
      if (dirty.size > limit) {
        for (const owner of changed) volatile.add(owner);
        return false;
      }
    }
  }
  return true;
}

function forgetBatch(plan, index) {
  const prior = plan.batches[index];
  if (!prior) return;
  const signature = plan.signatures.get(prior);
  signature.length--;
  // Equal counts can hide substitutions in a shared, multi-span draw.
  signature.ticket = {};
  signature.list = null;
  plan.batches[index] = null;
}

function split(plan, edits, counters) {
  const dirty = plan.colorEdits;
  if (dirty) {
    // A native visibility or winding change takes precedence. A returning
    // member will already read the latest tint and material in the live path.
    plan.colorEdits = undefined;
    edits = [...edits];
    for (const word of edits) dirty.delete(word >>> 1);
    for (const member of dirty) edits.push(2 * member + 1);
    edits.sort((a, b) => a - b);
  }
  const affected = new Map(),
    patches = [];
  const mask = (plan.mask ??= new Uint8Array(plan.objects.length));
  let from = 0,
    end = 0,
    current = 0;
  for (const word of edits) {
    const member = word >>> 1;
    let range = plan.ranges[current];
    while (range && range.first + range.count <= member) range = plan.ranges[++current];
    // Removed members are still tested by Rust until the next capture.
    if (!range || member < range.first) continue;
    const { start } = range;
    const index = start + member - range.first;
    if (dirty?.has(member)) {
      // Never admit a culled mesh because its material was edited.
      if (!plan.batches[index]) continue;
      counters.frameLiveChanges++;
    } else counters.frameChanges++;
    if (!affected.has(start)) {
      if (from < end) pack(plan, from, end);
      end = start + range.count;
      affected.set(start, end);
      from = start;
    }
    pack(plan, from, index);
    from = index + 1;
    mask[index] = word & 1 ? 1 : 2;
    forgetBatch(plan, index);
    patches.push({ start, index });
  }
  if (from < end) pack(plan, from, end);
  if (patches.length) plan.pending = { patches, affected };
}

export function replaySpan(span, resources, register, pass, counters) {
  const runs = span.runs;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    const batch = run.batch, signature = run.signature, objects = run.objects;
    const first = batch.drawPass !== pass || !batch.objects.length;
    if (first) {
      batch.drawPass = pass;
      if (batch.scratch?.length) batch.scratch.length = 0;
      batch.material = objects[0].material;
      batch.slot = register(batch.frameRow);
      batch.frameSpan = signature;
      // The previous complete draw contains exactly these guarded owners,
      // even across spans. A live suffix can only add to this set.
      if (batch.state === batch.worldDraw && batch.worldDraw?.span === signature.ticket)
        batch.retainedOwners = pass;
    }
    if (batch.retainedOwners !== pass) resources.renewBatch(batch, run.owners, pass, first);
    // A complete draw can span several guarded ranges. Track the prefix
    // actually visited so a live insertion can detach at precisely that row.
    if (first && batch.scratch &&
        (signature.list || signature.length === objects.length)) {
      batch.objects = signature.list || objects;
      batch.borrowed = objects.length;
    } else if (batch.objects === signature.list) batch.borrowed += objects.length;
    else {
      if (first && batch.scratch) batch.objects = batch.scratch;
      batch.objects.push(...objects);
    }
  }
  counters.culled += span.hidden;
  counters.nativeCulled += span.hidden;
  counters.frameReused += span.count;
  return span.count;
}

// A visibility change invalidates the draw order, not subscriptions on
// the still-owned scene. Never carry a subscription across tree generations.
class Inputs {
  guards = new Map();
  checks = [];
  shared = new Map();

  constructor(topology, volatile) {
    this.topology = topology;
    // The callback is retained by external resource listeners. Keep the
    // invalidation token independent from the owning scene and scheduler.
    const token = (this.token = { dirty: false });
    const colors = (this.colors = new Set());
    this.colorChange = (owner) => colors.add(owner);
    this.invalidate = (owner) => {
      token.dirty = true;
      if (owner) volatile.add(owner);
    };
  }

  watch(object) {
    if (this.guards.has(object)) return true;
    const guard = watchDraw(object, this.invalidate, this.shared, this.colorChange);
    if (!guard) return false;
    this.guards.set(object, guard);
    if (guard.hasPoll) this.checks.push(guard);
    return true;
  }

  valid(topology) {
    return this.topology === topology && !this.token.dirty && this.checks.every((g) => g.valid());
  }

  release() {
    for (const g of this.guards.values()) g.release();
  }
}

export class FrameSchedule {
  #last;
  #source;
  #inputs;
  #planes = new Float64Array(48);
  #camera = this.#planes.subarray(0, 24);
  #volatile = new WeakSet();
  #wait = 0;

  reset() {
    this.#inputs?.release();
    this.#inputs = this.#last = this.#source = undefined;
    this.#wait = 0;
  }

  // Confirm the structural and material dependencies before compacting
  // environment checks. Only simple untextured draws can be omitted there.
  begin(objects, shadows, exposure, strict, topology = objects, selection, counters) {
    if (!objects || objects.length < minimum) {
      this.reset();
      return;
    }
    const inputs = this.#inputs;
    if (
      inputs &&
      (!inputs.valid(topology) ||
        (inputs.colors.size && !changedColors(this.#last, inputs.colors, this.#volatile)))
    ) {
      if (counters && this.#last) {
        if (this.#inputs.topology !== topology) counters.frameTopologyInvalidations++;
        else counters.frameInputInvalidations++;
      }
      this.reset();
    }
    const plan = this.#last;
    if (
      plan &&
      plan.shadows === shadows &&
      plan.mapped === (exposure !== null) &&
      plan.strict === strict
    ) {
      if (plan.objects === objects) return plan;
      if (
        selection?.changes &&
        selection.previous === plan.objects &&
        moveCandidates(plan, objects, selection.changes)
      ) {
        this.#source = objects;
        plan.candidateChanges = selection.changes.length / 2;
        return plan;
      }
    }
    this.#last = undefined;
    if (this.#source !== objects) {
      this.#source = objects;
      return;
    }
    if (this.#wait > 0) {
      this.#wait--;
      return;
    }
    return { objects, shadows, mapped: exposure !== null, strict, topology };
  }

  validate(plan, tree, camera, shadow, counters) {
    // View preparation can call user getters that dispose the active target.
    if (!plan?.spans || plan !== this.#last || !this.#inputs) return false;
    if (
      !this.#inputs.token.dirty &&
      !this.#inputs.colors.size &&
      (!shadow || shadow.intersectsObject === Frustum.prototype.intersectsObject)
    ) {
      const packet = plan.packet;
      const full = shadow ? this.#planes : this.#camera;
      // Rust owns the validated selection, never the public Frustum. A new
      // layout, tree, shadow count or changed coefficient requires a full view.
      const retained = !packet.length && tree.retainedPlanes && plan.planeTree === tree &&
        plan.planeCount === full.length;
      plan.planeTree = undefined;
      const moved = writePlanes(full, 0, camera, retained);
      const lightMoved = shadow && writePlanes(full, 24, shadow, retained && !moved);
      const planes = retained && !moved && !lightMoved ? empty : full;
      counters.transferCalls++;
      counters.transferBytes += packet.byteLength + planes.byteLength;
      counters.frameBytes += packet.byteLength + planes.byteLength;
      const result = tree.matchesFrame(planes, packet, true);
      if (result instanceof Uint32Array) {
        counters.transferBytes += result.byteLength;
        counters.frameBytes += result.byteLength;
        let previous = -1;
        for (const word of result) {
          const index = word >>> 1;
          if (index <= previous || index >= plan.members) throw Error('Invalid frame change index');
          previous = index;
        }
      }
      if (result === true || result instanceof Uint32Array) {
        counters.frameChanges = counters.frameLiveChanges = 0;
        const edits = result === true ? empty : result;
        if (plan.colorEdits || edits.length) split(plan, edits, counters);
        plan.planeTree = tree;
        plan.planeCount = full.length;
        plan.packet = empty;
        counters.frameTests = plan.members;
        counters.frameCandidateChanges = plan.candidateChanges ?? 0;
        plan.candidateChanges = 0;
        return true;
      }
    }
    counters.frameFallbacks = 1;
    this.#last = undefined;
    return false;
  }

  // Rejoin live rows only after a successful submission. A formerly hidden
  // draw may need a non-ordinary path, in which case recapture next time.
  commit(plan) {
    if (plan !== this.#last || !this.#inputs) return;
    const { patches, affected } = plan.pending;
    for (const { start, index } of patches) {
      if (plan.mask[index] === 1) {
        const batch = plan.batches[index];
        if (!ordinary(batch)) {
          this.reset();
          return;
        }
        const signature = signatureFor(plan.signatures, batch);
        signature.layout = this.#inputs.guards.get(plan.objects[index])?.layout;
        signature.length++;
        signature.ticket = {};
        signature.list = null;
      }
      plan.mask[index] = 0;
      if (index + 1 < affected.get(start)) plan.spans[index + 1] = null;
    }
    for (const [start, end] of affected) pack(plan, start, end);
    plan.pending = null;
  }

  // Capture only after the host accepted geometry and material slots.
  // Dynamic properties that invalidate a plan are subsequently left live.
  capture(plan, resources, visible, counters) {
    const byObject = new Map();
    for (const b of resources.batches.values()) {
      if (!ordinary(b)) continue;
      for (const o of b.objects) byObject.set(o, b);
    }
    const { objects } = plan;
    const volatile = this.#volatile;
    const inputs = (this.#inputs ??= new Inputs(plan.topology, volatile));
    const signatures = new WeakMap(),
      colors = new WeakMap(),
      ranges = [],
      batches = new Array(objects.length),
      probes = [],
      spans = [];
    const rows = new Float64Array(objects.length * 6);
    let standard = false,
      span,
      at = 0;
    try {
      for (let i = 0; i < objects.length; i++) {
        const o = objects[i],
          m = o.material,
          g = o.geometry;
        const hidden = visible?.[i] === 2;
        const batch = byObject.get(o);
        const sphere = g?.boundingSphere;
        const eligible =
          (hidden || batch) &&
          o.id === o.id >>> 0 &&
          (!o.frustumCulled || sphere) &&
          !m?.wireframe &&
          !m?.alphaToCoverage &&
          !volatile.has(o) &&
          !volatile.has(g) &&
          !volatile.has(g?.drawRange) &&
          !volatile.has(g?.index) &&
          !volatile.has(g?.attributes?.position) &&
          !volatile.has(sphere) &&
          !volatile.has(sphere?.center) &&
          !volatile.has(m) &&
          !volatile.has(m?.emissive) &&
          !volatile.has(m?.color);
        if (!eligible || !inputs.watch(o)) {
          span = null;
          probes.push(o);
          continue;
        }
        if (!standard && m.isMeshStandardMaterial) {
          standard = true;
          probes.push(o);
        }
        if (!span || span.count >= spanLimit) {
          span = spans[i] = { batches: new Map(), count: 0, hidden: 0 };
          ranges.push({ start: i, first: at / 6, count: 0 });
        }
        recordColor(colors, m.color, at / 6);
        if (m.emissive) recordColor(colors, m.emissive, at / 6);
        if (!span.standard && m.isMeshStandardMaterial) span.standard = o;
        ranges[ranges.length - 1].count++;
        span.count++;
        if (hidden) span.hidden++;
        else {
          batches[i] = batch;
          const signature = signatureFor(signatures, batch);
          signature.layout = inputs.guards.get(o).layout;
          signature.length++;
          append(span, batch, o, signature);
        }
        const checkSide = m.side !== DoubleSide;
        rows[at++] = o.id;
        rows[at++] = sphere?.center.x ?? 0;
        rows[at++] = sphere?.center.y ?? 0;
        rows[at++] = sphere?.center.z ?? 0;
        rows[at++] = sphere?.radius ?? 0;
        rows[at++] =
          (o.frustumCulled ? 1 : 0) |
          (o.castShadow ? 2 : 0) |
          (hidden ? 0 : 4) |
          (checkSide ? 8 : 0) |
          (checkSide && !hidden && reversesWinding(o.matrixWorld) ? 16 : 0);
      }
      const members = at / 6;
      if (!inputs.token.dirty && !inputs.colors.size && members >= minimum) {
        for (const { start } of ranges) finishSpan(spans[start]);
        this.#last = Object.assign(plan, {
          members,
          probes,
          spans,
          ranges,
          colors,
          initialRanges: ranges.length,
          live: objects.length - members,
          signatures,
          batches,
          packet: rows.subarray(0, at),
        });
        counters.frameCaptured = members;
      } else this.#wait = 60;
    } finally {
      if (this.#last !== plan) {
        inputs.release();
        this.#inputs = undefined;
      }
    }
  }
}
