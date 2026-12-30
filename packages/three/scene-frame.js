// A plan holds only the ordinary parts of one visible object sequence.
// Preserve first material occurrence and source order across live draws.
// All camera, light, GPU resource and deferred draw work remains live.
import { Frustum, DoubleSide } from './three.core.js';
import { watchDraw } from './scene-guard.js';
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
    run = { batch, objects: [], owners: new Map(), signature };
    span.batches.set(batch, run);
  }
  run.objects.push(object);
  run.owners.set(object.material, object);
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
    if (batch) append(span, batch, plan.objects[i], plan.signatures.get(batch));
    else span.hidden++;
  }
  plan.spans[start] = span;
}

function split(plan, edits) {
  const affected = new Map();
  const mask = (plan.mask ??= new Uint8Array(plan.objects.length));
  let from = 0,
    end = 0;
  for (const word of edits) {
    const member = word >>> 1;
    const start = plan.starts[member];
    const index = plan.indices[member];
    if (!affected.has(start)) {
      if (from < end) pack(plan, from, end);
      end = start + plan.spans[start].count;
      affected.set(start, end);
      from = start;
    }
    pack(plan, from, index);
    from = index + 1;
    mask[index] = word & 1 ? 1 : 2;
    const prior = plan.batches[index];
    if (prior) {
      const signature = plan.signatures.get(prior);
      signature.length--;
      // Equal counts can hide substitutions in a shared, multi-span draw.
      signature.ticket = {};
      plan.batches[index] = null;
    }
  }
  if (from < end) pack(plan, from, end);
  plan.pending = { edits, affected };
}

export function replaySpan(span, resources, register, pass, counters) {
  for (const { batch, objects, owners, signature } of span.batches.values()) {
    const first = !batch.objects.length;
    if (first) {
      const material = objects[0].material;
      batch.material = material;
      batch.slot = register(batch.frameRow, material, null, false);
      batch.frameSpan = signature;
    }
    for (const [m, o] of owners) resources.batch(batch.key, batch.backend, o, null, m, false, pass);
    // Avoid QuickJS's argument limit on large homogeneous populations.
    batch.objects.push(...objects);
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
    this.invalidate = (owner) => {
      token.dirty = true;
      if (owner) volatile.add(owner);
    };
  }

  watch(object) {
    if (this.guards.has(object)) return true;
    const guard = watchDraw(object, this.invalidate, this.shared);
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
  #volatile = new WeakSet();
  #wait = 0;

  reset() {
    this.#inputs?.release();
    this.#inputs = this.#last = this.#source = undefined;
    this.#wait = 0;
  }

  // Confirm the structural and material dependencies before compacting
  // environment checks. Only simple untextured draws can be omitted there.
  begin(objects, shadows, exposure, strict, topology = objects) {
    if (!objects || objects.length < minimum) {
      this.reset();
      return;
    }
    if (this.#inputs && !this.#inputs.valid(topology)) this.reset();
    const plan = this.#last;
    if (
      plan &&
      plan.objects === objects &&
      plan.shadows === shadows &&
      plan.mapped === (exposure !== null) &&
      plan.strict === strict
    )
      return plan;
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
    if (!plan?.spans) return false;
    if (
      !this.#inputs.token.dirty &&
      (!shadow || shadow.intersectsObject === Frustum.prototype.intersectsObject)
    ) {
      writePlanes(this.#planes, 0, camera);
      if (shadow) writePlanes(this.#planes, 24, shadow);
      const planes = shadow ? this.#planes : this.#planes.subarray(0, 24);
      const packet = plan.packet;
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
        if (result.length) split(plan, result);
        counters.frameChanges = result.length;
      }
      if (result === true || result instanceof Uint32Array) {
        plan.packet = empty;
        counters.frameTests = plan.members;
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
    const { edits, affected } = plan.pending;
    for (const word of edits) {
      const member = word >>> 1;
      const index = plan.indices[member];
      if (word & 1) {
        const batch = plan.batches[index];
        if (!ordinary(batch)) {
          this.reset();
          return;
        }
        const signature = signatureFor(plan.signatures, batch);
        signature.length++;
        signature.ticket = {};
      }
      plan.mask[index] = 0;
      if (index + 1 < affected.get(plan.starts[member])) plan.spans[index + 1] = null;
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
      indices = [],
      starts = [],
      batches = [],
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
        if (!span || span.count >= spanLimit)
          span = spans[i] = { batches: new Map(), count: 0, hidden: 0 };
        indices.push(i);
        starts.push(i - span.count);
        span.count++;
        if (hidden) span.hidden++;
        else {
          batches[i] = batch;
          const signature = signatureFor(signatures, batch);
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
      if (!inputs.token.dirty && members >= minimum) {
        this.#last = Object.assign(plan, {
          members,
          probes,
          spans,
          indices,
          starts,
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
