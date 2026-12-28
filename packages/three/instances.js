// Compare private native matrix versions and material tints. The version is
// unique to one matrix write in this QuickJS runtime. A public array, custom
// transform or legacy backend retains the ordinary sync path.
export class InstanceRuns {
  #rows = new Float64Array(512);
  #pending = [];
  #used = 0;

  begin() {
    this.#pending.length = 0;
    this.#used = 0;
  }

  queue(batch, stats) {
    const objects = batch.objects;
    const first = objects[0];
    if (
      first.isInstancedMesh ||
      !first.isObject3D ||
      !first.matrixWorld.__tideMatrixStorage?.__tideMatrixStamp
    )
      return false;
    const n = objects.length;
    let cache = batch.runs;
    let changed = batch.state !== cache || !cache || cache.slot !== batch.slot || cache.count !== n;
    if (!cache || cache.tags.length < n) {
      cache = batch.runs = { tags: new Float64Array(n), tint: new Float64Array(n * 3) };
    }
    const tags = cache.tags,
      tint = cache.tint;
    // An exception or a later manual matrix must invalidate partially updated rows.
    if (batch.state === batch.runs || typeof batch.state === 'object') batch.state = null;
    for (let j = 0, k = 0; j < n; j++, k += 3) {
      const o = objects[j];
      const tag = o.matrixWorld.__tideMatrixStorage?.__tideMatrixStamp;
      if (!tag || o.id !== o.id >>> 0) return false;
      const color = batch.white ? null : (batch.override ?? o.material).color;
      const r = color ? color.r : 1,
        g = color ? color.g : 1,
        b = color ? color.b : 1;
      if (tags[j] !== tag || tint[k] !== r || tint[k + 1] !== g || tint[k + 2] !== b) {
        tags[j] = tag;
        tint[k] = r;
        tint[k + 1] = g;
        tint[k + 2] = b;
        changed = true;
      }
    }
    if (!changed) {
      batch.state = cache;
      stats.worldSkipped++;
      return true;
    }
    cache.count = n;
    cache.slot = batch.slot;
    const size = this.#used + 3 + n * 4;
    if (size > this.#rows.length) {
      const next = new Float64Array(Math.max(this.#rows.length * 2, size));
      next.set(this.#rows);
      this.#rows = next;
    }
    const dst = this.#rows;
    let i = this.#used;
    dst[i++] = batch.id;
    dst[i++] = batch.slot;
    dst[i++] = n;
    for (let j = 0, k = 0; j < n; j++) {
      dst[i++] = objects[j].id;
      dst[i++] = tint[k++];
      dst[i++] = tint[k++];
      dst[i++] = tint[k++];
    }
    this.#pending.push(batch);
    this.#used = i;
    return true;
  }

  flush(tree, backend, counters, fallback) {
    if (!this.#used) return 0;
    const packet = this.#rows.subarray(0, this.#used);
    counters.transferCalls++;
    counters.transferBytes += packet.byteLength;
    counters.worldBytes += packet.byteLength;
    const bytes = tree.syncInstances(packet);
    if (bytes == null) {
      let n = 0;
      for (const batch of this.#pending) n += fallback(backend, batch, batch.slot, counters);
      return n;
    }
    for (const batch of this.#pending) {
      batch.state = batch.runs;
      counters.worldBatches++;
      counters.worldInstances += batch.objects.length;
    }
    return bytes;
  }
}
