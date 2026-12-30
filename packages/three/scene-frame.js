// A plan holds only the ordinary parts of one visible object sequence.
// Preserve first material occurrence and source order across live draws.
// All camera, light, GPU resource and deferred draw work remains live.
import { Frustum, DoubleSide } from './three.core.js';
import { watchDraw } from './scene-guard.js';
import { reversesWinding } from './transparent-order.js';
import { writePlanes } from './visibility.js';

const empty = new Float64Array(0);
const minimum = 16;

// One operation per distinct batch in a contiguous span. A live mesh between
// spans can join the same batch; append in the same order as full traversal.
function append(span, batch, object, signatures) {
  let run = span.batches.get(batch);
  if (!run) {
    let signature = signatures.get(batch);
    if (!signature) signatures.set(batch, (signature = { length: 0, ticket: {} }));
    run = { batch, objects: [], owners: new Map(), signature };
    span.batches.set(batch, run);
  }
  run.signature.length++;
  run.objects.push(object);
  run.owners.set(object.material, object);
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
      if (tree.matchesFrame(planes, packet)) {
        plan.packet = empty;
        counters.frameTests = plan.members;
        return true;
      }
    }
    this.#last = undefined;
    return false;
  }

  // Capture only after the host accepted geometry and material slots.
  // Dynamic properties that invalidate a plan are subsequently left live.
  capture(plan, resources, visible, counters) {
    const byObject = new Map();
    for (const b of resources.batches.values()) {
      if (
        !b.frameRow ||
        b.white ||
        b.screen ||
        b.shade ||
        b.override ||
        b.surface ||
        !b.worldDraw ||
        b.state !== b.worldDraw
      )
        continue;
      for (const o of b.objects) byObject.set(o, b);
    }
    const { objects } = plan;
    const volatile = this.#volatile;
    const inputs = (this.#inputs ??= new Inputs(plan.topology, volatile));
    const signatures = new Map(),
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
          !m?.vertexColors &&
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
        if (!span || span.count >= 1024)
          span = spans[i] = { batches: new Map(), count: 0, hidden: 0 };
        span.count++;
        if (hidden) span.hidden++;
        else append(span, batch, o, signatures);
        const checkSide = !hidden && m.side !== DoubleSide;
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
          (checkSide && reversesWinding(o.matrixWorld) ? 16 : 0);
      }
      const members = at / 6;
      if (!inputs.token.dirty && members >= minimum) {
        this.#last = Object.assign(plan, {
          members,
          probes,
          spans,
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
