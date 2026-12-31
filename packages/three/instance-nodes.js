// Evaluate uniform and per-instance material inputs once per instance. The
// palette is shared across the camera submission; animated skeletons keep
// using their original single pose stream. No application attributes mutate.
import { fail } from './scene-resources.js';

// r188 range() derives the seed from the object ID, range salt, instance
// index and channel. PCG hash constants match Three's math/Hash.js.
function random(node, id, index, channel) {
  const seed = (Math.imul(id, 0x9e3779b9) ^ node.salt) + 4 * index + channel;
  const state = (Math.imul(seed, 747796405) + 2891336453) >>> 0;
  const word = Math.imul((state >>> ((state >>> 28) + 4)) ^ state, 277803737);
  return (((word >>> 22) ^ word) >>> 0) / 4294967296;
}
function evaluate(node, id, index, channel, time) {
  const read = (n) => evaluate(node.args[n], id, index, channel, time);
  switch (node.op) {
    case 'uniform': {
      const value = node.value;
      if (Number.isFinite(value)) return value;
      if (value?.isColor) return channel === 0 ? value.r : channel === 1 ? value.g : value.b;
      if (value?.isVector3) return value.getComponent(channel);
      return fail('Unsupported instance uniform');
    }
    case 'time':
      return time;
    case 'oscSine':
      return 0.5 - 0.5 * Math.cos(2 * Math.PI * read(0));
    case 'add':
      return read(0) + read(1);
    case 'sub':
      return read(0) - read(1);
    case 'mul':
      return read(0) * read(1);
    case 'div':
      return read(0) / read(1);
    case 'mix':
    case 'range': {
      const scalar = node.op === 'range' && node.args.every((x) => Number.isFinite(x.value));
      const t = node.op === 'range' ? random(node, id, index, scalar ? 0 : channel) : read(2);
      return (1 - t) * read(0) + t * read(1);
    }
    default:
      return fail('Unsupported per-instance node ' + node.op);
  }
}

export function instancePalette(object, m, entry, time, register) {
  if (
    m.outputNode ||
    m.maskNode ||
    m.maskShadowNode ||
    m.positionNode ||
    m.worldNormalNode ||
    m.emissiveNode ||
    m.directGainNode ||
    m.indirectGainNode ||
    m.planarReflectionNode ||
    m.receivedShadowPositionNode ||
    m.opacityNode ||
    m.normalNode ||
    m.roughnessNode ||
    (m.metalnessNode && !m.isMeshStandardMaterial)
  )
    fail('Per-instance nodes support color and Standard metalness only');
  const count = object.count;
  if (
    !object.isInstancedMesh ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    !object.instanceMatrix ||
    object.instanceMatrix.itemSize !== 16 ||
    count > object.instanceMatrix.count ||
    (object.instanceColor && count > object.instanceColor.count)
  )
    fail('Instance node materials require valid InstancedMesh attributes');
  const data = new Float32Array(count * 4);
  // A color node replaces the material color. Keep the original material
  // available to applications that clear the node on a later frame.
  const base = entry.row.slice();
  if (m.colorNode) base.fill(1, 0, 3);
  const common =
    !m.metalnessNode && m.colorNode ? register({ row: base, style: base.join(',') }) : entry.slot;
  for (let i = 0; i < count; i++) {
    const start = i * 4;
    for (let channel = 0; channel < 3; channel++) {
      const color = m.colorNode ? evaluate(m.colorNode, object.id, i, channel, time) : 1;
      const value = color * (object.instanceColor?.getComponent(i, channel) ?? 1);
      if (!Number.isFinite(value)) fail('Expected finite instance color');
      data[start + channel] = value;
    }
    let slot = common;
    if (m.metalnessNode) {
      const metal = evaluate(m.metalnessNode, object.id, i, 0, time);
      if (!Number.isFinite(metal)) fail('Expected finite instance metalness');
      const row = base.slice();
      row[4] = Math.round(row[4] - m.metalness) + Math.min(1, Math.max(0, metal));
      slot = register({ row, style: row.join(',') });
    }
    data[start + 3] = slot;
  }
  return data;
}
