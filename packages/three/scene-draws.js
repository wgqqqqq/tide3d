// Native tree owns transform revisions. The SDK only tracks the inputs that
// come from JS: batch identity, material slot, membership and linear tints.
// A new view, an aborted submission or a lost GPU handle forces replacement.
export class WorldDraws {
  #owners = new WeakMap();
  #count = 0;
  #order;
  preparedTriangles = 0;
  #queued = [];
  #rows = new Float64Array(128);
  #used = 0;
  #tints = [];
  #previous;
  #next;

  begin(tree) {
    this.reset();
    this.#previous = this.#owners.get(tree);
    // Null means an earlier GPU list may still need retiring after an abort.
    if (this.#previous) this.#owners.set(tree, null);
    // Each slot holds a distinct, opaque ticket, never a mesh or its GPU
    // data. A retained ordinal can keep its ticket through an entire pass.
    this.#next = this.#previous ?? [];
  }

  reset() {
    this.#count = 0;
    this.#order = undefined;
    this.preparedTriangles = 0;
    this.#queued.length = 0;
    this.#used = 0;
    this.#previous = this.#next = undefined;
  }

  // A contiguous run of guarded commands keeps its Rust ordinals. Validate
  // each command in place, without rebuilding a pending JS list or walking
  // through geometry and listener setup. Stop exactly before the first live
  // command: its getters can still affect a later run's layout.
  retain(order, start, pass, counters) {
    const previous = this.#previous;
    if (!previous) return 0;
    let ordinal = this.#count, instances = 0, triangles = 0;
    for (let i = start; i < order.length; i++) {
      const batch = order[i];
      const span = batch.frameSpan;
      if (batch.drawPass !== pass || !span || span.length !== batch.objects.length) break;
      const row = batch.worldDraw;
      if (!row || batch.state !== row || row.token !== previous[ordinal] ||
          row.span !== span.ticket || !row.prepared || row.prepared !== batch.geometry ||
          span.layout.detached || row.layoutRevision !== span.layout.revision)
        break;
      if (row.slot !== batch.slot) {
        this.#header(ordinal, batch, 0);
        row.slot = batch.slot;
      }
      batch.lastPass = pass;
      instances += span.length;
      triangles += batch.triangles * span.length;
      ordinal++;
    }
    const count = ordinal - this.#count;
    if (count) {
      this.#count = ordinal;
      this.#order = order;
      this.preparedTriangles += triangles;
      counters.framePreparedBatches += count;
      counters.framePreparedInstances += instances;
      counters.geometryReused += count;
      counters.worldRetained += count;
    }
    return count;
  }

  #header(index, batch, rows) {
    const p = this.#used;
    const size = p + 4 + rows * 4;
    if (size > this.#rows.length) {
      const next = new Float64Array(Math.max(size, this.#rows.length * 2));
      next.set(this.#rows);
      this.#rows = next;
    }
    this.#used = size;
    this.#rows[p] = index;
    this.#rows[p + 1] = batch.id;
    this.#rows[p + 2] = batch.slot;
    this.#rows[p + 3] = -1 - rows;
    return p;
  }

  queue(batch, stats) {
    const list = batch.objects;
    if (list[0].isInstancedMesh || !list[0].isObject3D) return false;
    const index = this.#count,
      n = list.length;
    let record = batch.worldDraw;
    let changed =
      !record ||
      !this.#previous ||
      record.token !== this.#previous[index] ||
      batch.state !== record ||
      record.count !== n;
    if (!record || record.data.length < n * 4)
      record = batch.worldDraw = { data: new Float64Array(n * 4) };
    // A complete guarded span certifies both identity and per-member tint.
    // When any live object joins the batch, compare the full input again.
    const span = batch.frameSpan?.length === n ? batch.frameSpan.ticket : null;
    const reuse = !changed && span && span === record.span;
    record.span = span;
    const layout = span && batch.frameSpan.layout;
    record.prepared = layout && !layout.detached && batch.geometry?.solid ? batch.geometry : null;
    record.layoutRevision = layout?.revision;
    const data = record.data;
    const tints = this.#tints;
    tints.length = 0;
    let uniform = n > 1;
    if (!reuse)
      for (let i = 0, j = 0; i < n; i++, j += 4) {
        const o = list[i];
        // Native draws consume the tree's world matrix. Check ownership
        // only, without pulling pending elements into a JS array.
        const world = o.matrixWorld;
        const storage = world.__tideMatrixRaw ?? world.__tideMatrixStorage;
        if (!storage?.__tideMatrixStamp || o.id !== o.id >>> 0) return false;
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
          if (changed || data[j] !== o.id) changed = true;
          else {
            if (i && (r !== data[1] || g !== data[2] || b !== data[3])) uniform = false;
            tints.push(i);
          }
          data[j] = o.id;
          data[j + 1] = r;
          data[j + 2] = g;
          data[j + 3] = b;
        }
      }
    // Keep a matching Rust group even when the palette order changes.
    // A negative header is -(1 + tint count), followed by [offset,r,g,b].
    // A shared tint covering the entire draw uses a single offset of -1.
    // Identity changes and dense mixed updates still send the full layout.
    uniform = uniform && tints.length === n;
    if (uniform) tints.length = 1;
    else if (tints.length === n) changed = true;
    if (changed || tints.length || record.slot !== batch.slot) {
      const p = this.#header(index, batch, changed ? n : tints.length);
      record.slot = batch.slot;
      if (changed) {
        this.#rows[p + 3] = record.count = n;
        this.#rows.set(data.length === n * 4 ? data : data.subarray(0, n * 4), p + 4);
      } else {
        let at = p + 4;
        for (const i of tints) {
          this.#rows[at++] = uniform ? -1 : i;
          this.#rows[at++] = data[i * 4 + 1];
          this.#rows[at++] = data[i * 4 + 2];
          this.#rows[at++] = data[i * 4 + 3];
        }
      }
    }
    if (changed) {
      stats.worldRebuilds++;
      this.#next[index] = record.token = {};
    } else stats.worldRetained++;
    // Only keep the merged order for a complete guarded draw. Single runs
    // already have immutable arrays. The signature belongs to this plan.
    if (span && list === batch.scratch) batch.frameSpan.list ??= list.slice();
    batch.state = null;
    this.#queued.push(batch);
    this.#count++;
    return true;
  }

  flush(tree, backend, counters, fallback) {
    const count = this.#count;
    if (!count && this.#previous === undefined) return 0;
    const packet = this.#rows.subarray(0, this.#used);
    counters.transferCalls++;
    counters.transferBytes += packet.byteLength;
    counters.worldBytes += packet.byteLength;
    const result = tree.executeWorld(count, packet);
    if (result == null) {
      counters.renderWorldFallbacks++;
      let bytes = 0;
      // Reconstruct the native subset only on rejection. An ordinary
      // command has a unique ticket at the corresponding ordinal. Other
      // draws (e.g. manual instances) were already synced in JS.
      let index = 0;
      for (const batch of this.#order ?? this.#queued) {
        if (index === count) break;
        if (batch.worldDraw?.token !== this.#next[index]) continue;
        bytes += fallback(backend, batch, batch.slot, counters);
        index++;
      }
      if (index !== count) throw Error('Incomplete native draw fallback');
      return bytes;
    }
    this.#next.length = count;
    if (count) this.#owners.set(tree, this.#next);
    else this.#owners.delete(tree);
    for (const batch of this.#queued) batch.state = batch.worldDraw;
    counters.worldResolved = result[4] ?? 0;
    counters.worldIndexed = result[5] ?? 0;
    counters.worldPatchRows += result[1];
    counters.worldSkipped += result[2];
    counters.worldBatches += count - result[2];
    counters.worldInstances += result[3];
    return result[0];
  }
}
