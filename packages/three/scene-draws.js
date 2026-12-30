// Native tree owns transform revisions. The SDK only tracks the inputs that
// come from JS: batch identity, material slot, membership and linear tints.
// A new view, an aborted submission or a lost GPU handle forces replacement.
export class WorldDraws {
  #owners = new WeakMap();
  #pending = [];
  #rows = new Float64Array(128);
  #used = 0;
  #previous;
  #next;

  begin(tree) {
    this.reset();
    this.#previous = this.#owners.get(tree);
    // Null means an earlier GPU list may still need retiring after an abort.
    if (this.#previous) this.#owners.set(tree, null);
    this.#next = {};
  }

  reset() {
    this.#pending.length = 0;
    this.#used = 0;
    this.#previous = this.#next = undefined;
  }

  queue(batch, stats) {
    const list = batch.objects;
    if (list[0].isInstancedMesh || !list[0].isObject3D) return false;
    const index = this.#pending.length,
      n = list.length;
    let record = batch.worldDraw;
    let changed =
      !record ||
      !this.#previous ||
      record.token !== this.#previous ||
      batch.state !== record ||
      record.index !== index ||
      record.slot !== batch.slot ||
      record.count !== n;
    if (!record || record.data.length < n * 4)
      record = batch.worldDraw = { data: new Float64Array(n * 4) };
    // A complete guarded span certifies both identity and per-member tint.
    // When any live object joins the batch, compare the full input again.
    const span = batch.frameSpan?.length === n ? batch.frameSpan.ticket : null;
    const reuse = !changed && span && span === record.span;
    record.span = span;
    const data = record.data;
    if (!reuse)
      for (let i = 0, j = 0; i < n; i++, j += 4) {
        const o = list[i];
        if (!o.matrixWorld.__tideMatrixStorage?.__tideMatrixStamp || o.id !== o.id >>> 0)
          return false;
        const c = batch.white ? null : (batch.override ?? o.material).color;
        const r = c ? c.r : 1,
          g = c ? c.g : 1,
          b = c ? c.b : 1;
        if (
          changed ||
          data[j] !== o.id ||
          data[j + 1] !== r ||
          data[j + 2] !== g ||
          data[j + 3] !== b
        ) {
          changed = true;
          data[j] = o.id;
          data[j + 1] = r;
          data[j + 2] = g;
          data[j + 3] = b;
        }
      }
    if (changed) {
      const size = this.#used + 4 + n * 4;
      if (size > this.#rows.length) {
        const next = new Float64Array(Math.max(size, this.#rows.length * 2));
        next.set(this.#rows);
        this.#rows = next;
      }
      const p = this.#used;
      this.#rows[p] = index;
      this.#rows[p + 1] = batch.id;
      this.#rows[p + 2] = record.slot = batch.slot;
      this.#rows[p + 3] = record.count = n;
      this.#rows.set(data.length === n * 4 ? data : data.subarray(0, n * 4), p + 4);
      this.#used = size;
      record.index = index;
      stats.worldRebuilds++;
    } else stats.worldRetained++;
    record.token = this.#next;
    batch.state = null;
    this.#pending.push(batch);
    return true;
  }

  flush(tree, backend, counters, fallback) {
    const count = this.#pending.length;
    if (!count && this.#previous === undefined) return 0;
    const packet = this.#rows.subarray(0, this.#used);
    counters.transferCalls++;
    counters.transferBytes += packet.byteLength;
    counters.worldBytes += packet.byteLength;
    const result = tree.executeWorld(count, packet);
    if (result == null) {
      counters.renderWorldFallbacks++;
      let bytes = 0;
      for (const batch of this.#pending) bytes += fallback(backend, batch, batch.slot, counters);
      return bytes;
    }
    if (count) this.#owners.set(tree, this.#next);
    else this.#owners.delete(tree);
    for (const batch of this.#pending) batch.state = batch.worldDraw;
    counters.worldPatchRows += result[1];
    counters.worldSkipped += result[2];
    counters.worldBatches += count - result[2];
    counters.worldInstances += result[3];
    return result[0];
  }
}
