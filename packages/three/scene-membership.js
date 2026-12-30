// Incremental membership for ordinary opaque draws. A link retains only a
// string and a numeric material row. Never retain a batch, mesh or resource
// from a previous view. SceneResources still owns all subscriptions.
import { DoubleSide } from './three.core.js';
import { hasPose } from './skin.js';
import { reversesWinding } from './transparent-order.js';

export class MeshMembership {
  #links = new WeakMap();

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
    ) return false;
    const b = batches.get(link.key);
    // The first visible member of every batch must take the full path:
    // validate drawRange, register its current slot and renew disposal hooks.
    // The first occurrence of each material must do the same, even on a
    // batch shared by several independently tinted materials.
    if (!b?.objects.length || b.source !== geometry || b.owners.get(material) !== pass)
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

  remember(object, material, entry, key, pass, shadows, mirrored) {
    // Changing any material input is observed by the normal first draw for
    // this variant every pass, including edits without a version change.
    entry.ordinaryPass = pass;
    let link = this.#links.get(object);
    if (!link) this.#links.set(object, (link = {}));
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
