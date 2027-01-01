// Retained draws may skip extraction only while both the tree and its inputs are unchanged.
import {
  Color,
  Material,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshStandardMaterial,
} from './three.core.js';
import { ordinaryTransform } from './tree.js';
import { instanceSource } from './instances.js';
import { lineList, quads } from './primitives.js';

export function sameMatrix(saved, offset, matrix) {
  if (matrix.length !== 16) return false;
  for (let i = 0; i < 16; i++) if (saved[offset + i] !== matrix[i]) return false;
  return true;
}

// Most material edits bypass Material.version. Keep the fast path to
// texture-free basic, Lambert and standard materials.
function untextured(m) {
  return !(
    m.map ||
    m.envMap ||
    m.alphaMap ||
    m.aoMap ||
    m.displacementMap ||
    m.emissiveMap ||
    m.lightMap ||
    m.normalMap ||
    m.bumpMap ||
    m.roughnessMap ||
    m.metalnessMap ||
    m.specularMap
  );
}
const spatialInputs = [
  'matrixAutoUpdate',
  'matrixWorldAutoUpdate',
  'matrixWorldNeedsUpdate',
  'matrix',
  'matrixWorld',
  'pivot',
  'updateMatrix',
  'updateMatrixWorld',
  'traverseVisible',
];
const lightInputs = [
  'color',
  'groundColor',
  'intensity',
  'angle',
  'penumbra',
  'distance',
  'decay',
  'target',
  'castShadow',
  'map',
];
const channels = ['position', 'normal', 'color', 'uv'];
const rgb = ['r', 'g', 'b'];
const xyz = ['x', 'y', 'z'];

// Only the native transform owner can guarantee hierarchy/pose invalidation.
// Enrol ordinary, writable THREE data fields after extraction succeeds. Shared
// objects fan out writes to all live views and dynamic draw blocks.
const subscriptions = new WeakMap();
function observe(object, keys, token, releases, optional) {
  // EventDispatcher creates _listeners lazily, even on a sealed material.
  if (!Object.isExtensible(object)) return [...keys];
  let entry = subscriptions.get(object);
  if (!entry) {
    const users = new Map();
    const invalidate = (key) => {
      // A retained view also observes e.g. position.version. Dispatch only
      // the requested fields to each view, but always fan out dispose events.
      for (const [view, fields] of users) {
        if (typeof key === 'string' && !fields.includes(key)) continue;
        view.dirty = true;
        view.invalidate?.(object);
      }
    };
    entry = { users, invalidate, properties: new Map() };
    subscriptions.set(object, entry);
    object.addEventListener?.('dispose', invalidate);
  }
  const { users, invalidate, properties } = entry;
  const prior = users.get(token);
  if (!prior) users.set(token, Array.isArray(keys) ? keys : [...keys]);
  else if (prior !== keys) users.set(token, [...prior, ...keys]);
  releases.push(() => {
    if (!users.delete(token) || users.size) return;
    subscriptions.delete(object);
    object.removeEventListener?.('dispose', invalidate);
    for (const [key, { get, original }] of properties) {
      const field = Object.getOwnPropertyDescriptor(object, key);
      // Never undo a user's deliberate redefinition or deletion.
      if (!field?.configurable || field.get !== get) continue;
      if (original) Object.defineProperty(object, key, original);
      else delete object[key];
    }
  });
  const poll = [];
  for (const key of keys) {
    const original = Object.getOwnPropertyDescriptor(object, key);
    const existing = properties.get(key);
    if (existing && existing.get === original?.get) continue;
    // A Mesh normally inherits its geometry's bounds. Notice the first
    // assignment of an object-specific sphere without polling every mesh.
    // Keep it out of enumeration until assigned, then restore a data field.
    if (key === optional && !(key in object)) {
      const get = () => undefined;
      Object.defineProperty(object, key, {
        configurable: true,
        get,
        set(value) {
          if (!Object.isExtensible(this)) throw new TypeError('Cannot add property ' + key);
          Object.defineProperty(this, key, {
            value,
            configurable: true,
            enumerable: true,
            writable: true,
          });
          if (this === object) invalidate(key);
        },
      });
      properties.set(key, { get });
      continue;
    }
    // Absent fields, inherited properties and accessors retain their exact
    // semantics. A short residual list is cheaper than emulating them.
    if (!original?.writable || !original.configurable || !original.enumerable) {
      poll.push(key);
      continue;
    }
    const get = () => original.value;
    Object.defineProperty(object, key, {
      configurable: true,
      enumerable: true,
      get,
      set(value) {
        // Assignment through a derived object normally creates a data field
        // on the receiver. Never write through to the shared prototype.
        if (this !== object) {
          Object.defineProperty(this, key, { ...original, value });
          return;
        }
        if (!Object.isExtensible(object) && Object.isFrozen(object))
          throw new TypeError('Cannot assign to frozen property ' + key);
        if (Object.is(original.value, value)) return;
        original.value = value;
        invalidate(key);
      },
    });
    properties.set(key, { get, original });
  }
  return poll;
}

const attributeInputs = ['version', 'array', 'itemSize', 'count', 'normalized', 'usage'];
const materialInputs = [
  'version',
  'visible',
  'color',
  'emissive',
  'emissiveIntensity',
  'opacity',
  'transparent',
  'forceSinglePass',
  'alphaTest',
  'alphaToCoverage',
  'depthTest',
  'depthWrite',
  'depthFunc',
  'blending',
  'polygonOffset',
  'polygonOffsetFactor',
  'polygonOffsetUnits',
  'side',
  'vertexColors',
  'roughness',
  'metalness',
  'fog',
  'wireframe',
  'flatShading',
  'toneMapped',
  'onBeforeCompile',
  'map',
  'envMap',
  'alphaMap',
  'aoMap',
  'displacementMap',
  'emissiveMap',
  'lightMap',
  'normalMap',
  'bumpMap',
  'roughnessMap',
  'metalnessMap',
  'specularMap',
];
const meshInputs = [
  'material',
  'geometry',
  'frustumCulled',
  'castShadow',
  'receiveShadow',
  'count',
  'instanceMatrix',
  'instanceColor',
  'morphTexture',
  'morphTargetInfluences',
];

// The native tree owns visibility, layers and poses. These subscriptions
// cover only classification, the local culling sphere and the triangle range.
// geometry() still checks buffer layouts and revisions at upload time.
const drawInputs = [
  'material',
  'geometry',
  'frustumCulled',
  'castShadow',
  'receiveShadow',
  'renderOrder',
  'morphTargetInfluences',
  'boundingSphere',
];
// r188's alphaTest setter only bumps version when crossing zero. Observe
// the backing value without replacing the public prototype accessor.
const drawMaterialInputs = [
  ...materialInputs.filter((k) => k !== 'alphaTest' && k !== 'onBeforeCompile'),
  '_alphaTest',
  'isMeshBasicMaterial',
  'isMeshLambertMaterial',
  'isMeshStandardMaterial',
];
const circleCoverage = Symbol.for('tide3d.circleCoverage');

// A derived type can supply its own alphaTest getter or computed flags
// without ever writing the fields observed below.
const simplePrototypes = new Set([
  MeshBasicMaterial.prototype,
  MeshLambertMaterial.prototype,
  MeshStandardMaterial.prototype,
]);

function drawMaterial(m, watch) {
  if (
    !m ||
    !simplePrototypes.has(Object.getPrototypeOf(m)) ||
    m.transparent ||
    !untextured(m) ||
    Object.hasOwn(m, 'alphaTest') ||
    !Object.hasOwn(m, '_alphaTest') ||
    !m.color?.isColor
  )
    return null;
  const absent = watch(m, drawMaterialInputs);
  // Never assume an accessor, inherited data or a sealed field will notify.
  if (
    absent.some((k) => k in m) ||
    watch(m.color, rgb).length ||
    (m.emissive && watch(m.emissive, rgb).length)
  )
    return null;
  // Basic and Lambert omit some Standard channels and vice versa. Leave
  // these absent rather than changing material.setValues() behaviour.
  const emissive = m.emissive;
  const check = () => {
    if (
      m.onBeforeCompile !== Material.prototype.onBeforeCompile ||
      (emissive && emissive.getHex !== Color.prototype.getHex) ||
      m.isMeshNormalMaterial ||
      m.isMeshToonMaterial ||
      m.isMeshPhysicalMaterial ||
      m.isMeshPhongMaterial ||
      m.isShaderMaterial ||
      m.isNodeMaterial ||
      m.isNodeEffect ||
      m.isInstanceNodeMaterial ||
      m.tideProgram ||
      m.transmission ||
      m[lineList] ||
      m[circleCoverage]
    )
      return false;
    for (let i = 0; i < absent.length; i++) if (m[absent[i]] !== undefined) return false;
    return true;
  };
  return check() ? check : null;
}

// A raw vertex edit need not evict the visibility plan. Track upload
// revisions independently, once per geometry. Non-observable layouts keep
// the general geometry() validation, as do replaced optional attributes.
function watchLayout(g, releases) {
  const { position, normal, uv, color } = g.attributes;
  const layout = { revision: 0, invalidate() { this.revision++; } };
  for (const attr of [position, g.index, normal, uv, color]) {
    if (attr && (attr.data || observe(attr, attributeInputs, layout, releases).length))
      return null;
  }
  return layout;
}

function drawGeometry(g, watch, layout) {
  if (!g?.isBufferGeometry || !g.drawRange || !g.attributes?.position) return null;
  const { attributes, index, drawRange, boundingSphere: sphere } = g;
  const { position, normal, uv, color } = attributes;
  const hdr = color?.array instanceof Float32Array;
  if (
    watch(g, ['index', 'attributes', 'drawRange', 'boundingSphere']).length ||
    watch(drawRange, ['start', 'count']).length ||
    watch(attributes, ['position']).length ||
    watch(position, ['count']).length ||
    (index && watch(index, ['count']).length) ||
    (sphere &&
      (!sphere.center ||
        watch(sphere, ['center', 'radius']).length ||
        watch(sphere.center, xyz).length))
  )
    return null;
  // deleteAttribute bypasses assignment. The color channel also determines
  // the shader variant, even if the buffer version does not change.
  return () => {
    if (layout && (attributes.normal !== normal || attributes.uv !== uv))
      layout.detached = true;
    return attributes.position === position &&
      attributes.color === color &&
      (color?.array instanceof Float32Array) === hdr;
  };
}

// Pass one fresh Map and one invalidator for a block of draws that are
// rebuilt and released together. Enrol each shared resource just once per
// block. Only its first draw needs a residual check on a clean frame.
export function watchDraw(object, invalidate, block, colorChange) {
  if (
    !object?.isMesh ||
    object.isInstancedMesh ||
    object.isBatchedMesh ||
    object.isSkinnedMesh ||
    object.isSky ||
    object.morphTargetInfluences ||
    object[instanceSource] ||
    object[quads] ||
    object.boundingSphere !== undefined
  )
    return null;
  const { material, geometry } = object;
  const token = { dirty: false, invalidate };
  const releases = [];
  // Only RGB component writes can use the scheduler's local invalidation.
  // Replacing the color object or disposing a resource still dirties the
  // entire guard, including any shared geometry that it enrolled.
  const tint = colorChange ? { dirty: false, invalidate: colorChange } : token;
  const watch = (o, keys) => observe(o, keys, keys === rgb ? tint : token, releases);
  const newMaterial = !block?.has(material);
  const newGeometry = !block?.has(geometry);
  function release() {
    token.dirty = true;
    for (const undo of releases) undo();
    releases.length = 0;
    if (block?.get(material) === token) block.delete(material);
    if (block?.get(geometry) === token) block.delete(geometry);
  }
  let enrolled = false;
  try {
    if (observe(object, drawInputs, token, releases, 'boundingSphere').length) return null;
    const materialCheck = newMaterial && drawMaterial(material, watch);
    if (newMaterial && !materialCheck) return null;
    const layout = newGeometry
      ? block && geometry?.attributes && watchLayout(geometry, releases)
      : block.get(geometry).layout;
    const geometryCheck = newGeometry && drawGeometry(geometry, watch, layout);
    if (newGeometry && !geometryCheck) return null;
    if (newMaterial) block?.set(material, token);
    if (newGeometry) {
      token.layout = layout;
      block?.set(geometry, token);
    }
    enrolled = true;
    return {
      layout,
      hasPoll: newMaterial || newGeometry,
      valid() {
        return (
          !token.dirty && (!materialCheck || materialCheck()) && (!geometryCheck || geometryCheck())
        );
      },
      release,
    };
  } finally {
    if (!enrolled) release();
  }
}

// Build flat checks only after a successful extraction. Check public values
// without reading instance or vertex payloads. A direct field read is cheaper
// in QuickJS than walking a list of property names for every mesh and attribute.
export function sceneGuard(scene, transforms, shadows) {
  if (
    scene.backgroundNode ||
    scene.parent ||
    scene.environment ||
    (scene.background && !scene.background.isColor)
  )
    return null;
  const checks = [],
    fields = [],
    arrays = [],
    order = [],
    resources = new Set(),
    nodes = new Set(),
    targets = [];
  const events = transforms && globalThis.__tideRetainedScan !== true ? new Map() : null;
  const poll = (o, keys) => {
    if (o)
      fields.push(
        o,
        keys,
        keys.map((k) => o[k]),
      );
  };
  const watch = (o, keys) => {
    if (!events) return poll(o, keys);
    if (!o) return;
    let set = events.get(o);
    if (!set) events.set(o, (set = new Set()));
    for (const key of keys) set.add(key);
  };
  const array = (a) => arrays.push(a, a.slice());
  function transform(o) {
    if (!ordinaryTransform(o)) return false;
    if (transforms?.owns(o)) return true;
    poll(o, spatialInputs);
    poll(o.position, xyz);
    poll(o.scale, xyz);
    poll(o.quaternion, ['x', 'y', 'z', 'w']);
    for (const m of [o.matrix, o.matrixWorld]) {
      // Avoid triggering exposure of private QuickJS matrix storage.
      const storage = m.__tideMatrixStorage ? '__tideMatrixStorage' : 'elements';
      poll(m, [storage]);
      array(m[storage]);
    }
    return true;
  }
  function attribute(a) {
    if (!a || resources.has(a)) return true;
    if (!a.isBufferAttribute || a.isInterleavedBufferAttribute) return false;
    resources.add(a);
    if (events) {
      watch(a, attributeInputs);
      return true;
    }
    const { array, version, itemSize, count, normalized, usage } = a;
    checks.push(
      () =>
        a.version === version &&
        a.array === array &&
        a.itemSize === itemSize &&
        a.count === count &&
        a.normalized === normalized &&
        a.usage === usage,
    );
    return true;
  }
  function material(m) {
    if (resources.has(m)) return true;
    if (
      !m ||
      !simplePrototypes.has(Object.getPrototypeOf(m)) ||
      m.isMeshPhysicalMaterial ||
      !untextured(m)
    )
      return false;
    resources.add(m);
    if (events) {
      watch(m, materialInputs);
      watch(m.color, rgb);
      watch(m.emissive, rgb);
      return true;
    }
    const {
      version,
      visible,
      color,
      emissive,
      emissiveIntensity,
      opacity,
      transparent,
      forceSinglePass,
      alphaTest,
      alphaToCoverage,
      depthTest,
      depthWrite,
      depthFunc,
      blending,
      polygonOffset,
      polygonOffsetFactor,
      polygonOffsetUnits,
      side,
      vertexColors,
      roughness,
      metalness,
      fog,
      wireframe,
      flatShading,
      toneMapped,
      onBeforeCompile,
    } = m;
    checks.push(
      () =>
        m.version === version &&
        m.visible === visible &&
        m.color === color &&
        m.emissive === emissive &&
        m.emissiveIntensity === emissiveIntensity &&
        m.opacity === opacity &&
        m.transparent === transparent &&
        m.forceSinglePass === forceSinglePass &&
        m.alphaTest === alphaTest &&
        m.alphaToCoverage === alphaToCoverage &&
        m.depthTest === depthTest &&
        m.depthWrite === depthWrite &&
        m.depthFunc === depthFunc &&
        m.blending === blending &&
        m.polygonOffset === polygonOffset &&
        m.polygonOffsetFactor === polygonOffsetFactor &&
        m.polygonOffsetUnits === polygonOffsetUnits &&
        m.side === side &&
        m.vertexColors === vertexColors &&
        m.roughness === roughness &&
        m.metalness === metalness &&
        m.fog === fog &&
        m.wireframe === wireframe &&
        m.flatShading === flatShading &&
        m.toneMapped === toneMapped &&
        m.onBeforeCompile === onBeforeCompile &&
        untextured(m),
    );
    watch(m.color, rgb);
    watch(m.emissive, rgb);
    return true;
  }
  function geometry(g) {
    if (resources.has(g)) return true;
    if (!g?.isBufferGeometry || !attribute(g.index)) return false;
    resources.add(g);
    const { index, attributes, drawRange } = g,
      { position, normal, color, uv } = attributes,
      { start, count } = drawRange;
    if (events) {
      watch(g, ['index', 'attributes', 'drawRange']);
      watch(drawRange, ['start', 'count']);
      // deleteAttribute() removes dictionary keys without invoking setters.
      checks.push(
        () =>
          attributes.position === position &&
          attributes.normal === normal &&
          attributes.color === color &&
          attributes.uv === uv,
      );
    } else
      checks.push(
        () =>
          g.index === index &&
          g.attributes === attributes &&
          g.drawRange === drawRange &&
          attributes.position === position &&
          attributes.normal === normal &&
          attributes.color === color &&
          attributes.uv === uv &&
          drawRange.start === start &&
          drawRange.count === count,
      );
    return channels.every((k) => attribute(g.attributes[k]));
  }
  function visit(o) {
    if (nodes.has(o) || !transform(o)) return false;
    nodes.add(o);
    if (o.isGroup || o.isMesh) watch(o, ['renderOrder']);
    const { parent, children, visible, layers } = o,
      mask = layers.mask;
    if (events && transforms.owns(o)) {
      watch(o, ['layers']);
      watch(layers, ['mask']);
    } else
      checks.push(
        () =>
          o.parent === parent &&
          o.children === children &&
          o.visible === visible &&
          o.layers === layers &&
          layers.mask === mask,
      );
    order.push(children, children.slice());
    // The native owner still invalidates hidden descendants' transform edits.
    // On the Web those transforms need explicit checks, even while hidden.
    if (visible === false) return transforms?.owns(o) || children.every(visit);
    if (o.isLight) {
      if ((shadows && o.castShadow) || o.map) return false;
      watch(o, lightInputs);
      watch(o.color, rgb);
      watch(o.groundColor, rgb);
      if (o.target) targets.push(o.target);
    } else if (o.isMesh) {
      if (
        o.isSkinnedMesh ||
        o.isSky ||
        o.material?.isInstanceNodeMaterial ||
        o.isBatchedMesh ||
        o.morphTargetInfluences ||
        o[quads] ||
        !material(o.material) ||
        !geometry(o.geometry) ||
        !attribute(o.instanceMatrix) ||
        !attribute(o.instanceColor)
      )
        return false;
      const {
        material: m,
        geometry: g,
        frustumCulled,
        castShadow,
        receiveShadow,
        count,
        instanceMatrix,
        instanceColor,
        morphTexture,
        morphTargetInfluences,
        [instanceSource]: source,
      } = o;
      if (events) {
        watch(o, meshInputs);
        // The stream binding is a deletable symbol, not an observed field.
        checks.push(() => o[instanceSource] === source);
      } else
        checks.push(
          () =>
            o.material === m &&
            o.geometry === g &&
            o.frustumCulled === frustumCulled &&
            o.castShadow === castShadow &&
            o.receiveShadow === receiveShadow &&
            o.count === count &&
            o.instanceMatrix === instanceMatrix &&
            o.instanceColor === instanceColor &&
            o.morphTexture === morphTexture &&
            o.morphTargetInfluences === morphTargetInfluences &&
            o[instanceSource] === source,
        );
      if (o.frustumCulled && (!o.isInstancedMesh || (!source && o.boundingSphere != null))) {
        const sphere =
          o.boundingSphere === undefined ? o.geometry.boundingSphere : o.boundingSphere;
        watch(o, ['boundingSphere']);
        if (!o.isInstancedMesh) watch(o.geometry, ['boundingSphere']);
        watch(sphere, ['center', 'radius']);
        watch(sphere?.center, xyz);
      }
    } else if (o.isLine || o.isPoints || o.isSprite || o.isCamera || o.isLOD) return false;
    return o.children.every(visit);
  }
  if (!visit(scene)) return null;
  for (const target of targets) {
    if (nodes.has(target)) continue;
    if (target.parent || target.children.length || !transform(target)) return null;
    watch(target, ['parent', 'children']);
    array(target.children);
  }
  watch(scene, ['environment', 'background', 'fog']);
  watch(scene.background, rgb);
  watch(scene.fog, ['color', 'near', 'far', 'density']);
  watch(scene.fog?.color, rgb);
  const token = { dirty: false };
  const releases = [];
  function release() {
    for (const undo of releases) undo();
    releases.length = 0;
  }
  if (events) {
    try {
      for (const [o, keys] of events) {
        const rest = observe(o, keys, token, releases);
        if (rest.length) poll(o, rest);
      }
    } catch (error) {
      release();
      throw error;
    }
    events.clear();
  }
  function sameArrays(arrays) {
    for (let i = 0; i < arrays.length; i += 2) {
      const a = arrays[i],
        values = arrays[i + 1];
      if (a.length !== values.length) return false;
      for (let k = 0; k < a.length; k++) if (a[k] !== values[k]) return false;
    }
    return true;
  }
  return {
    nodes: nodes.size,
    tracking: events ? 'events' : 'scan',
    release,
    ordered() {
      if (sameArrays(order)) return true;
      // Direct array reordering bypasses parent setters. Rebuild native
      // traversal slots even if another change also invalidates this view.
      transforms?.invalidateOrder();
      return false;
    },
    valid() {
      if (token.dirty) return false;
      if (transforms && !transforms.valid()) return false;
      for (let i = 0; i < checks.length; i++) if (!checks[i]()) return false;
      for (let i = 0; i < fields.length; i += 3) {
        const o = fields[i],
          keys = fields[i + 1],
          values = fields[i + 2];
        for (let k = 0; k < keys.length; k++) if (o[keys[k]] !== values[k]) return false;
      }
      return sameArrays(arrays);
    },
  };
}
