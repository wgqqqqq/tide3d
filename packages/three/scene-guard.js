// Retained draws may skip extraction only while both the tree and its inputs are unchanged.
import { ordinaryTransform } from './tree.js';
import { instanceSource } from './instances.js';
import { quads } from './primitives.js';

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
// objects fan out writes to all live views; the token never points at a scene.
const subscriptions = new WeakMap();
function observe(object, keys, token, releases) {
  // EventDispatcher creates _listeners lazily, even on a sealed material.
  if (!Object.isExtensible(object)) return [...keys];
  let entry = subscriptions.get(object);
  if (!entry) {
    const users = new Set();
    const invalidate = () => {
      for (const view of users) view.dirty = true;
    };
    entry = { users, invalidate, properties: new Map() };
    subscriptions.set(object, entry);
    object.addEventListener?.('dispose', invalidate);
  }
  const { users, invalidate, properties } = entry;
  users.add(token);
  releases.push(() => {
    if (!users.delete(token) || users.size) return;
    subscriptions.delete(object);
    object.removeEventListener?.('dispose', invalidate);
    for (const [key, { get, original }] of properties) {
      const field = Object.getOwnPropertyDescriptor(object, key);
      // Never undo a user's deliberate redefinition or deletion.
      if (field?.configurable && field.get === get) Object.defineProperty(object, key, original);
    }
  });
  const poll = [];
  for (const key of keys) {
    const original = Object.getOwnPropertyDescriptor(object, key);
    const existing = properties.get(key);
    if (existing && existing.get === original?.get) continue;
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
        invalidate();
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
      !(m?.isMeshBasicMaterial || m?.isMeshLambertMaterial || m?.isMeshStandardMaterial) ||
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
      if (o.frustumCulled && !o.isInstancedMesh) {
        const sphere =
          o.boundingSphere === undefined ? o.geometry.boundingSphere : o.boundingSphere;
        watch(o, ['boundingSphere']);
        watch(o.geometry, ['boundingSphere']);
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
