// Incremental membership for ordinary opaque draws. A link retains only a
// string and a numeric material row. Never retain a batch, mesh or resource
// from a previous view. SceneResources still owns all subscriptions.
import { FrontSide, BackSide, DoubleSide } from './three.core.js';
import { materialRow } from './scene-materials.js';
import { hasPose } from './skin.js';
import { reversesWinding } from './transparent-order.js';

export class MeshMembership {
  #links = new WeakMap();

  previousKey(object, material, shadows, mirrored) {
    const link = this.#links.get(object);
    if (
      link?.material === material.id &&
      link.mirrored === mirrored &&
      link.cast === (shadows && !!object.castShadow) &&
      link.receive === (shadows && !!object.receiveShadow) &&
      link.side === material.side
    ) return link.key;
  }

  append(object, material, geometry, shadows, batches, pass) {
    const link = this.#links.get(object);
    if (
      !link ||
      link.entry.ordinaryPass !== pass ||
      link.material !== material.id ||
      object.isInstancedMesh ||
      hasPose(object) ||
      link.cast !== (shadows && !!object.castShadow) ||
      link.receive !== (shadows && !!object.receiveShadow) ||
      link.doubleSided !== (material.side === DoubleSide)
    )
      return false;
    const b = batches.get(link.key);
    // The first visible member of every batch must take the full path:
    // validate drawRange, register its current slot and renew disposal hooks.
    // The first occurrence of each material must do the same, even on a
    // batch shared by several independently tinted materials.
    // SceneResources.batch detaches a borrowed run before appending.
    if (!b?.objects.length || (b.frameSpan && b.objects !== b.scratch) ||
        b.source !== geometry || b.owners.get(material) !== pass)
      return false;
    // Only native private storage carries a unique, nonzero write serial.
    // Web and public arrays always take the determinant path.
    if (!link.doubleSided) {
      const stamp = object.matrixWorld.__tideMatrixStorage?.__tideMatrixStamp;
      if ((!stamp || link.stamp !== stamp) && link.mirrored !== reversesWinding(object.matrixWorld))
        return false;
      link.stamp = stamp;
    }
    b.objects.push(object);
    return true;
  }

  // Re-enter an already classified native batch only after simple-material
  // validation. Keep mutable draw ranges, object flags and disposal live.
  // Matrix writes on public arrays always require a fresh determinant.
  classify(object, m, g, shadows, exposure, pass, resources, register) {
    const link = this.#links.get(object);
    if (
      !link ||
      !link.solid ||
      link.material !== m.id ||
      m.transparent ||
      m.alphaToCoverage ||
      m.wireframe ||
      m.vertexColors ||
      m.isInstanceNodeMaterial ||
      m.side !== link.side ||
      hasPose(object) ||
      link.cast !== (shadows && !!object.castShadow) ||
      link.receive !== (shadows && !!object.receiveShadow) ||
      (!object.isInstancedMesh && Math.max(m.color.r, m.color.g, m.color.b) > 1)
    )
      return false;
    const b = resources.batches.get(link.key);
    if (
      !b ||
      b.source !== g ||
      b.material !== m ||
      b.screen ||
      b.shade ||
      b.override ||
      b.surface ||
      b.instancePalette ||
      b.white !== !!object.isInstancedMesh ||
      g.drawRange.start !== b.start ||
      Math.min(g.drawRange.count, (g.index?.count ?? g.attributes.position.count) - b.start) !==
        b.count
    )
      return false;
    if (!link.doubleSided) {
      const stamp = object.matrixWorld.__tideMatrixStorage?.__tideMatrixStamp;
      if ((!stamp || link.stamp !== stamp) && link.mirrored !== reversesWinding(object.matrixWorld))
        return false;
      link.stamp = stamp;
    }
    const side = link.mirrored ? (m.side === FrontSide ? BackSide : FrontSide) : m.side;
    const entry = link.entry;
    if (
      materialRow(
        m,
        b.white,
        false,
        false,
        (link.cast ? 4 : 0) | (link.receive ? 8 : 0),
        exposure,
        entry,
        side,
      ) !== entry
    )
      return false;
    entry.pass = pass;
    entry.slot = register(entry, m, null, false);
    if (!object.isInstancedMesh) entry.ordinaryPass = pass;
    resources.batch(link.key, b.backend, object, null, m, false, pass);
    if (!b.objects.length) {
      b.slot = entry.slot;
      b.frameRow = entry;
      b.instanceCount = 0;
    }
    b.objects.push(object);
    if (object.isInstancedMesh) b.instanceCount += object.count;
    return true;
  }

  remember(object, material, entry, key, pass, shadows, mirrored, solid = false) {
    // Changing any material input is observed by the normal first draw for
    // this variant every pass, including edits without a version change.
    if (!object.isInstancedMesh) entry.ordinaryPass = pass;
    let link = this.#links.get(object);
    if (!link) this.#links.set(object, (link = {}));
    link.solid = solid;
    link.side = material.side;
    link.key = key;
    link.entry = entry;
    link.material = material.id;
    link.cast = shadows && !!object.castShadow;
    link.receive = shadows && !!object.receiveShadow;
    link.mirrored = mirrored;
    link.doubleSided = material.side === DoubleSide;
    link.stamp = object.matrixWorld.__tideMatrixStorage?.__tideMatrixStamp;
  }
}
