// Read live uniforms on every pass. The native host owns the command plan.
// A filter whose packed inputs match can dispatch it by attachment alone.
import { Matrix3, Matrix4, Vector3 } from './three.core.js';
import { basic, widths } from './target-shaders.js';
import { requireValue, validateMesh } from './target-validation.js';
import { instanceSource } from './instances.js';

const noEdits = new Uint32Array(0);

// Web keeps its aligned uniform layout. Match the private filter header
// expanded by the native host: four mat4s and a padded mat3, all identity.
let clipHeader;
function identityHeader() {
  if (clipHeader) return clipHeader;
  clipHeader = new Float32Array(84);
  for (let offset = 0; offset < 64; offset += 16)
    for (let i = 0; i < 4; i++) clipHeader[offset + i * 5] = 1;
  for (let i = 0; i < 3; i++) clipHeader[64 + i * 5] = 1;
  return clipHeader;
}

// Compare packed bytes, including signed zero and NaN payloads. Bound JS
// work for uniform arrays: send large blocks directly to the native plan.
function matchesClip(previous, bits, count) {
  if (previous?.length !== count) return false;
  for (let i = 0; i < count; i++) if (previous[i] !== bits[i]) return false;
  return true;
}

const multiply = Matrix4.prototype.multiplyMatrices;
const { getNormalMatrix, set: setNormal, setFromMatrix4, invert, transpose } = Matrix3.prototype;

// Native Object3D has a pair of lazy, read-only matrix handles. Until
// either escapes, capture the input at this draw's exact publication point.
// A getter can force publication immediately, even before submit, after a
// failed draw, or after the object has been removed. Never retain the pass.
const pendingDrawMatrices = Symbol.for('tide3d.pendingDrawMatrices');
function publishMatrices(row, o) {
  const mv = o.modelViewMatrix;
  multiply.call(mv, { elements: row }, { elements: row.subarray(16) });
  // Use the methods at capture time, even after a prototype edit.
  getNormalMatrix.call({
    elements: o.normalMatrix.elements, set: setNormal, setFromMatrix4, invert, transpose,
  }, mv);
}

function snapshotMatrices(camera, o) {
  const pending = Object.getOwnPropertyDescriptor(o, 'modelViewMatrix')?.get?.[pendingDrawMatrices]?.(o);
  const normal = Matrix3.prototype;
  if (!pending || pending.publish === null ||
      Matrix4.prototype.multiplyMatrices !== multiply ||
      normal.getNormalMatrix !== getNormalMatrix || normal.setFromMatrix4 !== setFromMatrix4 ||
      normal.set !== setNormal || normal.invert !== invert || normal.transpose !== transpose) return;
  const view = Object.getOwnPropertyDescriptor(camera.matrixWorldInverse, 'elements')?.value;
  const model = o.matrixWorld.__tideMatrixStorage ??
    Object.getOwnPropertyDescriptor(o.matrixWorld, 'elements')?.value;
  if (!Array.isArray(view) || view.length !== 16 || !Array.isArray(model) || model.length !== 16)
    return;
  const row = new Float64Array(32);
  row.set(view);
  row.set(model, 16);
  // An input element getter can itself expose a matrix. Publish the same
  // snapshot immediately in that case, without reading either input twice.
  if (pending.publish === null) publishMatrices(row, o);
  else pending.publish = publishMatrices.bind(null, row);
  return row;
}

// Compute in draw order. A live uniform can observe this draw's matrices
// and change the next draw's inputs. Never prepare later draws in advance.
// Web, custom matrix methods and typed replacements stay in JS.
function prepareMatrices(backend, camera, o, c) {
  const mv = o.modelViewMatrix;
  const normal = o.normalMatrix;
  if (
    mv.multiplyMatrices !== multiply ||
    normal.getNormalMatrix !== getNormalMatrix ||
    normal.setFromMatrix4 !== setFromMatrix4 ||
    normal.set !== setNormal ||
    normal.invert !== invert ||
    normal.transpose !== transpose
  ) return;
  // Do not read an accessor ahead of the matrix it may depend on.
  // In particular the normal array can depend on the just-written model-view.
  const dst = Object.getOwnPropertyDescriptor(mv, 'elements')?.value;
  const n = Object.getOwnPropertyDescriptor(normal, 'elements')?.value;
  const view = Object.getOwnPropertyDescriptor(camera.matrixWorldInverse, 'elements')?.value;
  const model = o.matrixWorld.__tideMatrixStorage ??
    Object.getOwnPropertyDescriptor(o.matrixWorld, 'elements')?.value;
  if (
    !Array.isArray(view) || !Array.isArray(model) || !Array.isArray(dst) || !Array.isArray(n) ||
    dst === model || dst === view || n === model || n === view || dst === n
  ) return;
  c.transferCalls++;
  const packed = backend.target_matrices(view, model, dst, n);
  if (packed) c.passNativeMatrices++;
  return packed;
}

function writeUniforms(p, shader, array, base) {
  for (let field = 0; field < p.fields.length; field++) {
    const { key, slot, n, type, array: isArray } = p.fields[field];
    const value = shader.uniforms[key]?.value;
    const index = (slot - base) * 4;
    if (!isArray && type === 'float' && typeof value === 'number') {
      array[index] = value;
      continue;
    }
    if (type === 'mat4') {
      if (ArrayBuffer.isView(value) || typeof value?.[0] === 'number') {
        requireValue(value.length === n * 16, 'invalid mat4 uniform ' + key);
        array.set(value, index);
      } else {
        for (let i = 0; i < n; i++) {
          const v = isArray ? value?.[i] : value;
          requireValue(v?.isMatrix4, 'invalid mat4 uniform ' + key);
          array.set(v.elements, index + 16 * i);
        }
      }
      continue;
    }
    // WebGL accepts both densely packed arrays and individual vectors.
    // The uniform block pads each GLSL element to a vec4 boundary.
    const width = widths[type];
    const flat = ArrayBuffer.isView(value) || typeof value?.[0] === 'number';
    if (flat) requireValue(value.length === n * width, 'invalid ' + type + ' uniform ' + key);
    for (let i = 0; i < n; i++) {
      const dst = index + i * 4;
      const v = isArray ? value?.[i] : value;
      if (flat) {
        for (let j = 0; j < width; j++) array[dst + j] = value[i * width + j];
      } else if (width === 1 && typeof v === 'number') array[dst] = v;
      else if (
        (width === 2 && v?.isVector2) ||
        (width === 3 && (v?.isVector3 || v?.isColor)) ||
        (width === 4 && (v?.isVector4 || v?.isQuaternion))
      )
        v.toArray(array, dst);
      else requireValue(false, 'missing or invalid ' + type + ' uniform ' + key);
    }
  }
}

export class TargetCommands {
  #eye = new Vector3();
  #uniforms = new Float32Array(1024);
  #bits = new Uint32Array(this.#uniforms.buffer);
  #layers = null;
  #draws = new WeakMap();

  resetScreen() {
    this.#layers = null;
  }

  submit(pass, objects, counters, clock, sorted) {
    const { backend, canvas, attachment, mixed, preserve } = pass;
    const id = attachment?.id ?? 0;
    const {
      words, values, matrices, matrixBytes, prior, stream, slots, slot, cached, next, calls, triangles, filter, replay,
    } = this.#encode(pass, objects, counters);
    const synced = clock();
    counters.syncMs = sorted == null ? null : synced - sorted;
    if (mixed) {
      backend.target_layer(id, words, values);
    } else if (stream) {
      // An exception or rejected submission invalidates the producer's
      // snapshot. The next pass resends every row.
      this.#draws.delete(stream);
      let accepted;
      if (replay) accepted = backend.target_replay_clip(id, !!slot);
      else if (matrices) accepted = backend.target_draw_batch(id, calls, words, values, matrices);
      else if (pass.clip && calls) accepted = backend.target_draw_clip(id, calls, words, values, !!slot);
      else accepted = backend.target_draw_compact(id, calls, words, values);
      if (!accepted) return;
      const state = cached ?? {};
      state.rows = next;
      if (!replay) state.clip = filter ? this.#bits.slice(0, values.length) : undefined;
      const plans = slots ?? [];
      state.mesh = filter ? objects[0].o.id : undefined;
      plans[slot] = state;
      plans.recent = slot;
      this.#draws.set(stream, plans);
    } else {
      if (!backend.target_draw(id, canvas.width, canvas.height, words, values, !!prior)) return;
      if (preserve)
        this.#layers = {
          width: canvas.width,
          height: canvas.height,
          count: (prior?.count ?? 0) + 1,
          words,
          values: values.slice(),
        };
    }
    counters.passDraws = calls;
    counters.submitMs = synced == null ? null : clock() - synced;
    counters.passBytes = replay ? 0 : words.byteLength + values.byteLength + matrixBytes;
    return { calls, triangles };
  }

  #encode(pass, objects, c) {
    const { backend, resources, camera, canvas, bg, target, attachment, mixed, preserve } = pass;
    const id = attachment?.id ?? 0;
    const clip = pass.clip;
    const eye = !clip && this.#eye.setFromMatrixPosition(camera.matrixWorld);
    // Pass buffers are consumed synchronously by both host backends.
    // Reuse a typed uniform arena, including zeroed alignment padding.
    let data = this.#uniforms,
      used = 4;
    data[0] = bg.r;
    data[1] = bg.g;
    data[2] = bg.b;
    data[3] = 1;
    // A native SurfaceTexture is presented once. For explicit autoClear=false
    // replay prior canvas commands with frozen uniforms before the next layer.
    // Offscreen draws keep their normal independent attachment lifetime.
    const prior = preserve && this.#layers;
    if (!target && !mixed) this.resetScreen();
    if (prior) {
      requireValue(
        prior.width === canvas.width && prior.height === canvas.height,
        'clear the screen after resizing',
      );
      requireValue(prior.count < 64, 'clear the screen before composing more than 64 layers');
      data.set(prior.values);
      used = prior.values.length;
    }
    let commands = prior ? Array.from(prior.words) : null;
    // The fallback still sends the original aligned stream. Native passes
    // share a camera header and keep a draw table per target, including
    // the screen. Always capture user uniforms anew, even if version is
    // unchanged: arrays, colors and getter-backed values are live.
    // A resized target gets a new attachment record, hence a new table.
    const standalone = !preserve && !mixed;
    const stream = standalone && backend.target_draw_compact ? (attachment ?? this) : null;
    // Partial uploads depend on ordered texture writes, not on command
    // compression. Preserved screen prefixes and mixed layers stay whole.
    const patchable = standalone && !!backend.target_image_patch;
    // Keep the number of synchronous matrix callbacks bounded for large
    // scenes while covering small shader and overlay passes.
    const nativeMatrices = !clip && stream && objects.length <= 16 && backend.target_matrices;
    const batch = nativeMatrices && backend.target_draw_batch;
    let matrices = null, matrixBytes = 0;
    // Two filters can alternate on the same ping-pong attachment. The
    // mesh id is only a slot hint; recheck every binding and value below.
    // Ordinary packets always own slot zero, even when interleaved.
    const slots = stream && this.#draws.get(stream);
    let slot = 0;
    if (slots && clip && backend.target_replay_clip) {
      const mesh = objects[0].o.id;
      if (slots[1]?.mesh === mesh ||
          (slots[0]?.mesh != null && slots[0].mesh !== mesh && slots.recent === 0)) slot = 1;
    }
    let cached = slots?.[slot];
    const previous = cached?.rows;
    let next = stream ? (previous ?? []) : null;
    let expanded = 4,
      commandWords = 0;
    if (stream && !clip) {
      data.set(camera.matrixWorldInverse.elements, 4);
      data.set(camera.projectionMatrix.elements, 20);
      eye.toArray(data, 36);
      data[39] = target?.height ?? canvas.height;
      used = 40;
    }
    let triangles = 0,
      calls = 0;
    for (const { o, m, side } of objects) {
      validateMesh(o, m, id);
      const g = o.geometry,
        start = g.drawRange.start;
      const count = Math.min(g.drawRange.count, (g.index ?? g.attributes.position).count - start);
      if (count <= 0) continue;
      const shader = m.isShaderMaterial
        ? m
        : basic(m, o.isInstancedMesh, !target, !!o.instanceColor, c.samples);
      let p;
      try {
        p = resources.program(m, shader, target, id, o, mixed, c, side);
      } catch (error) {
        const location = target ? 'target ' + id : 'canvas';
        throw Error(
          m.type +
            ' ' +
            (m.name || '#' + m.id) +
            ' on ' +
            (o.name || '#' + o.id) +
            ' (' +
            location +
            '): ' +
            (error?.message ?? error),
        );
      }
      requireValue(!o[instanceSource], 'Bound instances require the standard material path');
      let n = o.isInstancedMesh ? o.count : 1;
      if (!o.isInstancedMesh && g.isInstancedBufferGeometry) {
        n = g.instanceCount;
        if (n === Infinity) {
          const a = g.getAttribute(p.instanceNames[0]);
          requireValue(a, 'set instanceCount for geometry without instance attributes');
          n = a.count * a.meshPerAttribute;
        }
        if (!n) continue;
      }
      const handles = resources.mesh(o, p, n, c);
      const size = p.slots * 4;
      expanded = Math.ceil(expanded / 64) * 64 + size;
      commandWords += 9 + p.samplers.length;
      const offset = stream ? used : Math.ceil(used / 64) * 64;
      const row = batch && snapshotMatrices(camera, o);
      if (row) {
        matrices ??= Array(calls).fill(null);
        matrixBytes += row.byteLength;
        c.passNativeMatrices++;
      }
      if (matrices) matrices.push(row ?? null);
      const packedSize = stream && !clip && !row ? 41 : 0;
      const end = offset + size - (stream ? 84 - packedSize : 0);
      if (end > data.length) {
        const grown = new Float32Array(Math.max(end, data.length * 2));
        grown.set(data.subarray(0, used));
        this.#uniforms = data = grown;
        this.#bits = new Uint32Array(grown.buffer);
      }
      data.fill(0, stream ? offset + packedSize : used, end);
      used = end;
      const packed = !row && nativeMatrices && prepareMatrices(backend, camera, o, c);
      if (packed) data.set(packed, offset);
      else if (!clip && !row) {
        o.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, o.matrixWorld);
        o.normalMatrix.getNormalMatrix(o.modelViewMatrix);
        data.set(o.matrixWorld.elements, offset);
        if (stream) {
          data.set(o.modelViewMatrix.elements, offset + 16);
          data.set(o.normalMatrix.elements, offset + 32);
        }
      }
      if (!stream && clip) data.set(identityHeader(), offset);
      else if (!stream) {
        data.set(camera.matrixWorldInverse.elements, offset + 16);
        data.set(camera.projectionMatrix.elements, offset + 32);
        data.set(o.modelViewMatrix.elements, offset + 48);
        for (let i = 0; i < 9; i++)
          data[offset + 64 + i + Math.floor(i / 3)] = o.normalMatrix.elements[i];
        eye.toArray(data, offset + 80);
        data[offset + 83] = target?.height ?? canvas.height;
      }
      if (p.fields.length)
        writeUniforms(p, shader, data.subarray(offset + packedSize, end), stream ? 21 : 0);
      const old = previous?.[calls];
      let dirty =
        !old ||
        old[0] !== p.id ||
        old[1] !== handles[0] ||
        old[2] !== handles[1] ||
        old[3] !== handles[2] ||
        old[4] !== start ||
        old[5] !== count ||
        old[6] !== n;
      // Keep the live sampler reads in order. Copy the unchanged prefix
      // only if a binding actually changes in this compact row.
      let keys = dirty ? [] : null;
      for (let i = 0; i < p.samplers.length; i++) {
        const key = p.samplers[i];
        const texture = shader.uniforms[key]?.value;
        requireValue(!target || (!target.textures.includes(texture) && (!texture || texture !== target.depthTexture)), 'Render target feedback loop');
        let handle;
        try {
          handle = resources.sample(texture, c, patchable);
        } catch (e) {
          throw Error(
            m.type +
              ' ' +
              (m.name || '#' + m.id) +
              ' on ' +
              (o.name || '#' + o.id) +
              ' uniform ' +
              key +
              ': ' +
              e.message,
          );
        }
        if (!dirty) {
          if (old[9 + i] === handle) continue;
          dirty = true;
          keys = old.slice(9, 9 + i);
        }
        keys.push(handle);
      }
      if (!stream) (commands ??= []).push(p.id, ...handles, start, count, n, offset, size, ...keys);
      else if (dirty) {
        const row = [p.id, ...handles, start, count, n, size - 84, keys.length, ...keys];
        (commands ??= []).push(calls, ...row);
        if (next === previous) next = previous.slice(0, calls);
        next.push(row);
        c.passEdits++;
      } else if (next !== previous) next.push(old);
      c.instances += n;
      triangles += (count * n) / 3;
      calls++;
    }
    // Empty ranges still submit a regular clear with a complete header.
    if (stream && clip && !calls) {
      slot = 0;
      cached = slots?.[0];
      data.fill(0, 4, 40);
      used = 40;
    }
    if (stream && next.length !== calls) next = next.slice(0, calls);
    const filter = stream && clip && calls && backend.target_replay_clip && used <= 64;
    const replay = filter && !commands && matchesClip(cached?.clip, this.#bits, used);
    c.passExpandedBytes = 4 * (commandWords + expanded);
    return {
      words: commands?.length ? Uint32Array.from(commands) : noEdits,
      values: replay ? null : data.subarray(0, used),
      filter,
      replay,
      matrices,
      matrixBytes,
      prior,
      stream,
      slots,
      slot,
      cached,
      next,
      calls,
      triangles,
    };
  }
}
