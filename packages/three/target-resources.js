// One handle namespace per renderer. Only successful uploads acquire an
// owner. Material programs and source images retire with their last user.
import {
  BufferAttribute,
  HalfFloatType,
  Matrix4,
  NearestFilter,
  RepeatWrapping,
  SRGBColorSpace,
} from './three.core.js';
import { generatedMips, shaderMipFlags, packMips, shaderSampling } from './texture-sampling.js';
import { translateProgram } from './target-shaders.js';
import { programFlags, requireValue, validateTarget } from './target-validation.js';

const empty = new Uint8Array(0);
const rgbaPatch = Symbol.for('tide3d.rgbaPatch');
function pixels(t) {
  const { width: w, height: h, data } = t.image;
  if (data) return data;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(t.image, 0, 0, w, h);
  return new Uint8Array(ctx.getImageData(0, 0, w, h).data.buffer);
}
const bytes = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
const identity = new Float32Array(new Matrix4().elements);
const noMap = { image: { width: 1, height: 1, data: new Uint8Array(4) }, version: 0 };

function imageFlags(t, target) {
  return (
    (!target && shaderMipFlags(t)) ||
    (target ? 1 : 0) |
      (target && generatedMips(t) ? 1 << 18 : 0) |
      (t.type === HalfFloatType ? 2 : 0) |
      (target?.depthBuffer ? 4 : 0) |
      (t.magFilter === NearestFilter ? 8 : 0) |
      (t.wrapS === RepeatWrapping ? 16 : 0) |
      (t.colorSpace === SRGBColorSpace ? 32 : 0) |
      (target?.samples === 4 ? 64 : 0)
  );
}

export class TargetResources {
  #next = 0;
  #identity = 0;
  #depth = new WeakMap();
  #cache = new WeakMap();
  #sources = new WeakMap();
  #dispose = new Set();
  #programs = new Map();
  constructor(backend) {
    this.backend = backend;
  }
  get programCount() {
    return this.#programs.size;
  }
  dispose() {
    for (const release of this.#dispose) release();
    if (this.#identity) this.backend.target_release(this.#identity);
    this.#identity = 0;
  }
  #record(owner) {
    let entry = this.#cache.get(owner);
    if (!entry) {
      entry = { handles: [] };
      this.#cache.set(owner, entry);
      const release = () => {
        if (this.#cache.get(owner) !== entry) return;
        owner.removeEventListener?.('dispose', release);
        this.#dispose.delete(release);
        this.#cache.delete(owner);
        for (const id of entry.handles) this.backend.target_release(id);
        if (entry.image) this.#releaseImage(entry.image);
        if (entry.programs) for (const { p } of entry.programs.values()) this.#releaseProgram(p);
      };
      if (owner._listeners || Object.isExtensible(owner))
        owner.addEventListener?.('dispose', release);
      this.#dispose.add(release);
    }
    return entry;
  }

  // Target lifetime and draw-table identity both follow RenderTarget.dispose(),
  // including setSize(). Sampling an attachment must never allocate it.
  attachment(target, counters) {
    validateTarget(target);
    const t = target.texture;
    const count = target.textures.length;
    const flags = imageFlags(t, target) | ((count - 1) << 16);
    const { width, height } = t.image;
    const record = this.#record(target);
    if (
      record.texture === t &&
      record.outputs?.length === count &&
      (count === 1 ||
        target.textures.every(
          (v, i) =>
            record.outputs[i] === v &&
            record.versions[i] === v.version &&
            record.sampling[i] === imageFlags(v, target),
        )) &&
      record.version === t.version &&
      record.flags === flags &&
      record.width === width &&
      record.height === height
    )
      return record;
    if (record.id && record.handles.length !== count)
      throw Error('Dispose a render target before changing attachment count');
    const id = record.id ?? this.#next + 1;
    if (!record.id) {
      for (let i = 0; i < count; ++i) record.handles.push(++this.#next);
    }
    // Only expose a complete attachment set. A failed resize invalidates
    // previous contents too, since a sibling may already have been replaced.
    const sampling = target.textures.map((v) => imageFlags(v, target));
    try {
      for (let i = count - 1; i >= 0; --i)
        this.backend.target_image(id + i, width, height, i ? sampling[i] & ~4 : flags, empty);
    } catch (error) {
      record.outputs = record.id = undefined;
      for (const handle of record.handles.splice(0)) this.backend.target_release(handle);
      throw error;
    }
    record.sampling = sampling;
    record.versions = target.textures.map((v) => v.version);
    record.outputs = target.textures.slice();
    Object.assign(record, { id, version: t.version, texture: t, flags, width, height });
    if (counters) counters.transferCalls += count;
    return record;
  }
  #releaseImage(image) {
    if (--image.refs) return;
    image.variants.delete(image.flags);
    this.backend.target_release(image.id);
  }
  aliasDepth(texture, target) {
    texture.image.width = target.width;
    texture.image.height = target.height;
    this.#depth.set(texture, { target, owner: texture.renderTarget });
  }
  sample(texture, counters, patchable) {
    if (texture?.isDepthTexture) {
      const { target, owner } = this.#depth.get(texture) ?? {};
      requireValue(
        target &&
          owner &&
          texture.renderTarget === owner &&
          owner.depthTexture === texture &&
          this.#cache.has(target),
        'depthTexture sampled before rendering',
      );
      return this.sample(target.texture, counters, patchable);
    }
    const t = texture ?? noMap;
    if (t.isRenderTargetTexture) {
      const record = this.#cache.get(t.renderTarget);
      const index = record?.outputs?.indexOf(t) ?? -1;
      requireValue(index >= 0, 'render target texture sampled before rendering');
      return record.id + index;
    }
    // TextureLoader publishes a texture before its asynchronous decode.
    // Use the shared empty texel until the real image is ready.
    if (t.isTexture && t.image == null) return this.sample(null, counters);
    // Clones share source pixels and dirty notifications. A manual mip chain
    // belongs to the Texture itself, and sampler flags are part of the GPU view.
    const flags = imageFlags(t, null);
    const source = flags & 128 ? t : (t.source ?? t);
    let variants = this.#sources.get(source);
    if (!variants) this.#sources.set(source, (variants = new Map()));
    const { width, height } = t.image;
    let image = variants.get(flags);
    if (
      !image ||
      image.version !== source.version ||
      image.pixels !== t.image ||
      image.width !== width ||
      image.height !== height
    ) {
      const id = image?.id ?? ++this.#next;
      // Only an adjacent, single-level RGBA8 revision can patch a resident
      // view. In particular a hidden panel can advance more than one revision.
      const patch = patchable && t[rgbaPatch];
      if (
        patch &&
        this.backend.target_image_patch &&
        flags & 2048 &&
        image &&
        image.version + 1 === patch.version &&
        source.version === patch.version &&
        image.pixels === patch.image &&
        patch.image === t.image &&
        image.width === width &&
        image.height === height
      ) {
        this.backend.target_image_patch(id, patch.x, patch.y, patch.width, patch.pixels);
        counters.texturePatchUploads++;
        counters.texturePatchBytes += patch.pixels.byteLength;
        counters.textureBytes += patch.pixels.byteLength;
      } else {
        const data = flags & 128 ? packMips(t) : pixels(t);
        this.backend.target_image(id, width, height, flags, data);
        counters.textureBytes += data.byteLength;
      }
      if (!image) {
        image = { id, flags, variants, refs: 0 };
        variants.set(flags, image);
      }
      Object.assign(image, { version: source.version, pixels: t.image, width, height });
      counters.textureUploads++;
      counters.transferCalls++;
    } else counters.textureReuses++;
    const record = this.#record(t);
    if (record.image !== image) {
      image.refs++;
      if (record.image) this.#releaseImage(record.image);
      record.image = image;
    }
    return image.id;
  }

  #identityBuffer(counters) {
    if (!this.#identity) {
      const id = ++this.#next;
      this.backend.target_buffer(id, bytes(identity));
      this.#identity = id;
      counters.instanceBytes += identity.byteLength;
      counters.transferCalls++;
    }
    return this.#identity;
  }

  #instances(mesh, p, count, counters) {
    const matrix = mesh.instanceMatrix;
    const owner = mesh.isInstancedMesh ? mesh : mesh.geometry;
    const cache = this.#record(owner);
    const records = (cache.instances ??= new Map());
    let stream = records.get(p.instanceKey);
    if (!stream) {
      stream = { refs: [], versions: [], divisors: [] };
      records.set(p.instanceKey, stream);
    }
    requireValue(
      Number.isInteger(count) &&
        count > 0 &&
        count <= 0xffffffff &&
        (!matrix ||
          (matrix.array instanceof Float32Array &&
            matrix.itemSize === 16 &&
            count <= matrix.count &&
            matrix.meshPerAttribute === 1)),
      'invalid instance matrix or count',
    );
    const attrs = p.instanceNames.map((name) =>
      name === 'instanceColor' && mesh.instanceColor
        ? mesh.instanceColor
        : mesh.geometry.getAttribute(name),
    );
    let dirty =
      stream.source !== matrix || stream.version !== matrix?.version || count > (stream.rows ?? 0);
    for (let i = 0; i < attrs.length; i++) {
      const a = attrs[i];
      requireValue(
        a?.isInstancedBufferAttribute &&
          !a.isInterleavedBufferAttribute &&
          a.itemSize === p.instanceWidths[i] &&
          Number.isInteger(a.meshPerAttribute) &&
          a.meshPerAttribute > 0 &&
          Number.isInteger(a.count) &&
          a.count >= Math.ceil(count / a.meshPerAttribute),
        'invalid or short instance attribute ' + p.instanceNames[i],
      );
      if (
        stream.refs[i] !== a ||
        stream.versions[i] !== a.version ||
        stream.divisors[i] !== a.meshPerAttribute
      )
        dirty = true;
    }
    if (dirty) {
      let values = matrix?.array;
      if (attrs.length || !matrix) {
        const stride = p.instanceStride;
        requireValue(count * stride <= 67108864, 'instance buffer exceeds 256 MiB');
        values = new Float32Array(count * stride);
        for (let row = 0; row < count; row++) {
          const dst = row * stride;
          if (matrix) {
            for (let j = 0; j < 16; j++) values[dst + j] = matrix.array[row * 16 + j];
          } else values.set(identity, dst);
          let start = dst + 16;
          for (const a of attrs) {
            const source = Math.floor(row / a.meshPerAttribute);
            for (let k = 0; k < a.itemSize; k++) values[start++] = a.getComponent(source, k);
          }
        }
      }
      const id = stream.id ?? ++this.#next;
      this.backend.target_buffer(id, bytes(values));
      if (!stream.id) cache.handles.push(id);
      stream.id = id;
      counters.instanceBytes += values.byteLength;
      counters.transferCalls++;
      stream.source = matrix;
      stream.version = matrix?.version;
      stream.rows = values.length / p.instanceStride;
      stream.refs = attrs;
      stream.versions = attrs.map((a) => a.version);
      stream.divisors = attrs.map((a) => a.meshPerAttribute);
    }
    return stream.id;
  }
  mesh(mesh, p, n, counters) {
    const g = mesh.geometry,
      record = this.#record(g);
    const cache = (record[p.attrKey] ??= {});
    let changed = !cache.versions;
    if (!changed) {
      for (let i = 0; i < p.names.length; i++) {
        const a = g.getAttribute(p.names[i]);
        if (cache.versions[i] !== a?.version || cache.refs[i] !== a) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      const count = g.attributes.position.count;
      const attrs = p.names.map((name) => g.getAttribute(name));
      let packed =
        this.backend.target_attributes && Number.isInteger(count) && count > 0 && count <= 1048576;
      for (let i = 0; i < attrs.length; i++) {
        const a = attrs[i];
        if (i >= 3)
          requireValue(a && a.count >= count, 'missing or short vertex attribute ' + p.names[i]);
        if (!a) continue;
        requireValue(
          !a.isInterleavedBufferAttribute && a.itemSize === p.widths[i],
          'unsupported attribute layout',
        );
        if (
          !(a.array instanceof Float32Array) ||
          a.normalized ||
          !Number.isInteger(a.count) ||
          a.count * a.itemSize !== a.array.length ||
          a.getComponent !== BufferAttribute.prototype.getComponent
        )
          packed = false;
      }
      const id = cache.id ?? ++this.#next;
      if (packed) {
        // Rust reads the original views, interleaves the GPU layout and
        // zero-fills missing/short attributes with no JS per-vertex calls.
        const columns = attrs.map((a) => (a ? bytes(a.array) : empty));
        this.backend.target_attributes(id, count, p.widths, columns);
        for (const column of columns) counters.geometryBytes += column.byteLength;
      } else {
        const values = new Float32Array(count * p.stride);
        let offset = 0;
        for (let i = 0; i < attrs.length; i++) {
          const a = attrs[i],
            size = p.widths[i];
          if (a) {
            for (let j = 0; j < Math.min(count, a.count); j++)
              for (let k = 0; k < size; k++)
                values[j * p.stride + offset + k] = a.getComponent(j, k);
          }
          offset += size;
        }
        this.backend.target_buffer(id, bytes(values));
        counters.geometryBytes += values.byteLength;
      }
      if (!cache.id) record.handles.push(id);
      cache.id = id;
      cache.refs = attrs;
      cache.versions = attrs.map((a) => a?.version);
      counters.geometryUploads++;
      counters.transferCalls++;
    }
    if (g.index && (record.index !== g.index || record.version !== g.index.version)) {
      const id = record.ix ?? ++this.#next;
      const indices = Uint32Array.from(g.index.array);
      this.backend.target_buffer(id, bytes(indices));
      if (!record.ix) record.handles.push(id);
      record.ix = id;
      record.index = g.index;
      record.version = g.index.version;
      counters.geometryBytes += indices.byteLength;
      counters.transferCalls++;
    }
    const instances =
      mesh.isInstancedMesh || g.isInstancedBufferGeometry
        ? this.#instances(mesh, p, n, counters)
        : this.#identityBuffer(counters);
    return [cache.id, g.index ? record.ix : 0, instances];
  }
  #releaseProgram(p) {
    if (--p.refs) return;
    this.#programs.delete(p.key);
    this.backend.target_release(p.id);
  }

  program(m, shader, target, id, mesh, mixed, counters, side) {
    const flags = programFlags(m, target, mixed, counters.samples, side);
    if (m.alphaToCoverage && counters.samples === 4) counters.alphaToCoverage++;
    // Avoid hashing long GLSL source on every draw. Material edits follow
    // three.js needsUpdate semantics. Rebind changed textures every pass.
    const programs = (this.#record(m).programs ??= new Map());
    const instanced = !!mesh.isInstancedMesh;
    const colored = instanced && !!mesh.instanceColor;
    const attrs = mesh.geometry.attributes;
    const columns = [];
    for (const name in attrs) {
      if (Object.hasOwn(attrs, name) && attrs[name].isInstancedBufferAttribute) columns.push(name);
    }
    if (colored) columns.push('instanceColor');
    // The ordinary layout has no per-instance columns. Avoid serializing
    // an empty schema on every draw, still checking for new columns above.
    const layout =
      instanced || columns.length ? JSON.stringify([instanced, colored, columns.sort()]) : '';
    const variant =
      !layout && !target
        ? flags
        : [
            flags,
            layout,
            target?.texture.type,
            target?.texture.colorSpace,
            target?.samples,
            target?.textures.length,
          ].join('/');
    const cached = programs.get(variant);
    if (
      cached &&
      cached.version === m.version &&
      cached.map === !!m.map &&
      cached.vertex === shader.vertexShader &&
      cached.fragment === shader.fragmentShader
    ) {
      const names = cached.p.samplers;
      let i = 0;
      for (; i < names.length; i++) {
        if (cached.sampling[i] !== shaderSampling(shader.uniforms[names[i]]?.value)) break;
      }
      if (i === names.length) return cached.p;
    }
    const sampling = (k) => shaderSampling(shader.uniforms[k]?.value);
    const key = JSON.stringify([
      variant,
      !!shader.isRawShaderMaterial,
      shader.defines,
      shader.vertexShader,
      shader.fragmentShader,
      Object.keys(shader.uniforms)
        .filter((k) => sampling(k))
        .map((k) => k + ':' + sampling(k))
        .sort(),
    ]);
    let p = this.#programs.get(key);
    if (!p) {
      p = translateProgram(shader, mesh, columns, !target, target?.textures.length);
      // Reflect once. A flat list avoids allocating Map iterator pairs on
      // every draw. Only the layout is immutable, values are always live.
      p.fields = Array.from(p.uniforms, ([key, field]) => ({ key, ...field }));
      p.id = ++this.#next;
      this.backend.target_program(
        p.vertex,
        p.fragment,
        new Uint32Array([p.id, id, flags, p.samplers.length, ...p.layout]),
      );
      p.key = key;
      p.refs = 0;
      this.#programs.set(key, p);
      counters.transferCalls++;
    }
    if (cached?.p !== p) {
      p.refs++;
      if (cached) this.#releaseProgram(cached.p);
    }
    programs.set(variant, {
      p,
      version: m.version,
      map: !!m.map,
      vertex: shader.vertexShader,
      fragment: shader.fragmentShader,
      sampling: p.samplers.map(sampling),
    });
    return p;
  }
}
