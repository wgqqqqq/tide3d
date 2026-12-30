// Lane movement is an optional GpuKernel client. Topology and routes are
// uploaded on creation or closure changes. The GPU owns all mutable queues.
import { GpuKernel } from './gpu-kernel.js';
import { RoadNetwork } from './network.js';
import { indexRegions, closureTarget } from './network-regions.js';
import shader from './kernels/lanes.js';

const UNIT = 60000;
const NONE = 0xffffffff;
const valid = (id, count) => Number.isInteger(id) && id >= 0 && id < count;

// Route controls occupy the original two tables. A separate tail maps each
// source region to a dense output offset, with zero header for prefix views.
function project(controls, offsets) {
  controls[2] = offsets ? controls.length - offsets.length : 0;
  if (offsets) controls.set(offsets, controls[2]);
}

function command(groups, closed, region, routes, previous, offsets) {
  const controls = new Uint32Array(4 + routes.length * 2 + groups);
  controls[0] = closed;
  controls[1] = region;
  project(controls, offsets);
  controls.set(routes, 4);
  controls.set(previous, 4 + routes.length);
  return controls;
}

// Shared topology and static seeds are distinct from the live eight-word
// state per agent. The signed position can become negative during a turn.
export function packLanes(road, { agents, regions = [{ x: 0, z: 0 }], offset = 1.35, gap = 4 }) {
  if (!(road instanceof RoadNetwork)) throw TypeError('Expected RoadNetwork');
  const n = road.nodes.length,
    lanes = 2 * road.edges.length;
  if (n > 128 || lanes > 512 || !lanes)
    throw RangeError('Expected at most 128 nodes and 1–256 edges');
  if (!Array.isArray(agents) || !agents.length || agents.length > 128)
    throw RangeError('Expected 1–128 agents per region');
  const width = agents.length;
  if (
    !Array.isArray(regions) ||
    !regions.length ||
    regions.length > 65535 ||
    regions.length * width > 100000
  )
    throw RangeError('Expected 1–65535 regions with up to 100000 agents total');
  const groups = regions.length,
    count = width * groups;
  const spacing = Math.round(gap * UNIT);
  if (
    !Number.isFinite(gap) ||
    spacing < 1 ||
    !Number.isFinite(offset) ||
    offset < 0 ||
    offset >= gap
  )
    throw RangeError('Invalid lane spacing or offset');
  const routes = 8 + lanes * 8,
    origins = routes + n * n,
    seeds = origins + groups * 2;
  const data = new Uint32Array(seeds + count * 3);
  const floats = new Float32Array(data.buffer);
  data.set([width, groups, n, lanes, spacing]);
  floats[5] = offset;
  const ids = new Int32Array(n * n).fill(-1);
  for (let lane = 0; lane < lanes; lane++) {
    const pair = road.edges[lane >> 1];
    const from = pair[lane % 2],
      to = pair[1 - (lane % 2)];
    const a = road.nodes[from],
      b = road.nodes[to];
    const dx = b.x - a.x,
      dz = b.z - a.z,
      length = Math.sqrt(dx * dx + dz * dz);
    const units = Math.round(length * UNIT);
    if (units < 3 * spacing || units > 0x3fffffff)
      throw RangeError('Invalid fixed-point lane length');
    ids[from * n + to] = lane;
    const at = 8 + lane * 8;
    data.set([from, to, units], at);
    floats.set([a.x, a.z, dx / length, dz / length], at + 3);
  }

  const starts = agents.map(({ id: key, from, to, goal = to, progress, speed }, id) => {
    if (key !== undefined) throw TypeError('Named agents require a single Rust NetworkFlow');
    const lane = ids[from * n + to];
    if (
      !valid(from, n) ||
      !valid(to, n) ||
      !valid(goal, n) ||
      lane < 0 ||
      goal === from ||
      !Number.isFinite(speed) ||
      speed <= 0 ||
      (progress !== undefined && !Number.isFinite(progress))
    )
      throw RangeError('Invalid network agent ' + id);
    const length = data[8 + lane * 8 + 2];
    const p = Math.round(progress === undefined ? length / 2 : progress * UNIT);
    if (p < spacing || p > length - spacing) throw RangeError('Insufficient space before junction');
    return { id, from, to, lane, goal, p, speed, links: 0 };
  });
  const tails = new Array(lanes);
  for (const start of [...starts].sort((a, b) => b.p - a.p)) {
    const ahead = tails[start.lane];
    if (ahead) {
      if (ahead.p - start.p < spacing) throw RangeError('Insufficient initial lane spacing');
      start.links = ahead.id + 1;
      ahead.links |= (start.id + 1) << 8;
    }
    tails[start.lane] = start;
  }

  const state = new Uint32Array(count * 8);
  const boxes = new Float64Array(groups * 4);
  const x = road.nodes.map((node) => node.x),
    z = road.nodes.map((node) => node.z);
  const pad = spacing / UNIT + offset;
  const left = Math.min(...x) - pad,
    bottom = Math.min(...z) - pad;
  const right = Math.max(...x) + pad,
    top = Math.max(...z) + pad;
  for (let r = 0; r < groups; r++) {
    const { x, z, speedScale = 1 } = regions[r];
    if (
      ![x, z, speedScale].every(Number.isFinite) ||
      Math.abs(x) > 1e6 ||
      Math.abs(z) > 1e6 ||
      speedScale <= 0
    )
      throw RangeError('Invalid network region ' + r);
    floats.set([x, z], origins + 2 * r);
    boxes.set([left + x, bottom + z, right + x, top + z], 4 * r);
    for (let j = 0; j < width; j++) {
      const a = starts[j],
        id = r * width + j;
      const cruise = Math.round(a.speed * speedScale * 1000);
      if (cruise <= 0 || cruise > spacing) throw RangeError('Invalid scaled speed at agent ' + id);
      const s = seeds + id * 3,
        base = id * 8;
      data[s] = a.from;
      data[s + 1] = a.goal;
      data[s + 2] = cruise;
      state[base] = state[base + 1] = a.lane;
      state[base + 2] = a.goal;
      state[base + 3] = a.p;
      state[base + 6] = cruise;
      state[base + 7] = a.links;
    }
  }
  const open = road.nextLanes();
  data.set(open, routes);
  const controls = command(groups, -1, 0, open, open);
  let stranded = 0;
  for (const a of starts)
    if (open[a.to * n + (a.goal === a.to ? a.from : a.goal)] === NONE) stranded += groups;
  return { groups, count, width, state, data, controls, boxes, open, stranded };
}

export class GpuNetworkFlow {
  #road;
  #kernel;
  #width;
  #count;
  #open;
  #routes;
  #closed = -1;
  #region = 0;
  #regions;
  #controls;
  #boxes;
  #view;
  #all;
  #offsets;
  #stats;
  #bound = false;

  constructor(road, options) {
    const { groups, count, width, state, data, controls, boxes, open, stranded } = packLanes(
      road,
      options,
    );
    this.#regions = indexRegions(options.regions);
    this.#road = road;
    this.#width = width;
    this.#count = count;
    this.#boxes = boxes;
    this.#open = this.#routes = open;
    this.#all = { visible: count };
    const { visible, offsets } = this.#window(options.view);
    this.#controls = controls;
    this.#offsets = offsets;
    project(controls, offsets);
    this.#stats = {
      tick: 0,
      observedTick: 0,
      visible,
      moving: 0,
      waiting: 0,
      stranded,
      delivered: 0,
      rerouted: 0,
      occupants: 0,
      violations: 0,
      poseBytes: 0,
      summaryBytes: 0,
    };
    this.#kernel = new GpuKernel({
      shader,
      groups,
      state,
      data,
      controls,
      reportWords: groups * 8,
    });
  }

  get stats() {
    return this.#stats;
  }
  get submittedTick() {
    return this.#live().submittedTick;
  }
  #live() {
    if (!this.#kernel) throw Error('GpuNetworkFlow disposed');
    return this.#kernel;
  }
  bind(mesh) {
    if (mesh?.instanceMatrix?.count < this.#count)
      throw RangeError('Expected capacity for all regions');
    this.#live().bind(mesh, this.#stats.visible);
    this.#bound = true;
    return this;
  }

  // Only whole-region windows can be narrowed without a per-frame readback
  // of the number of visible vehicles. Reject a partial clip explicitly.
  #window(view) {
    if (view === undefined) return this.#all;
    const { minX, minZ, maxX, maxZ } = view;
    const last = this.#view;
    if (
      last &&
      minX === last.minX &&
      minZ === last.minZ &&
      maxX === last.maxX &&
      maxZ === last.maxZ
    )
      return last;
    if (![minX, minZ, maxX, maxZ].every(Number.isFinite) || minX > maxX || minZ > maxZ)
      throw RangeError('Invalid network view');
    const b = this.#boxes;
    let visible = 0,
      offsets;
    for (let k = 0; k < b.length; k += 4) {
      if (b[k] > maxX || b[k + 1] > maxZ || b[k + 2] < minX || b[k + 3] < minZ) continue;
      if (b[k] < minX || b[k + 1] < minZ || b[k + 2] > maxX || b[k + 3] > maxZ)
        throw RangeError('Expected whole regions. Use NetworkFlow for arbitrary clipping');
      const region = k / 4;
      if (!offsets && visible !== region * this.#width) {
        offsets = new Uint32Array(b.length / 4).fill(NONE);
        for (let i = 0; i < visible / this.#width; i++) offsets[i] = i * this.#width;
      }
      if (offsets) offsets[region] = visible;
      visible += this.#width;
    }
    // A pan within the same set of regions needs no new control upload.
    if (offsets && this.#offsets && offsets.every((v, i) => this.#offsets[i] === v))
      offsets = this.#offsets;
    return (this.#view = { minX, minZ, maxX, maxZ, visible, offsets });
  }

  #project(offsets) {
    if (this.#offsets === offsets) return;
    project(this.#controls, offsets);
    this.#kernel[Symbol.for('tide3d.projection')](this.#controls);
    this.#offsets = offsets;
  }

  step(closed = -1, view) {
    return this.advance(1, closed, view);
  }
  advance(steps, closed = -1, view) {
    this.#live();
    if (!this.#bound) throw Error('Bind a mesh before stepping');
    if (!Number.isInteger(steps) || steps < 1 || steps > 120)
      throw RangeError('Expected 1–120 network steps');
    const { region, edge } = closureTarget(closed, this.#regions, this.#road.edges.length);
    const { visible, offsets } = this.#window(view);
    if (edge !== this.#closed || region !== this.#region) {
      const next = edge < 0 ? this.#open : this.#road.nextLanes(edge);
      // When a closure moves, the new target was previously open.
      const previous = region === this.#region ? this.#routes : this.#open;
      const controls = command(this.#boxes.length / 4, edge, region, next, previous, offsets);
      this.#kernel.controls(controls);
      this.#controls = controls;
      this.#offsets = offsets;
      this.#closed = edge;
      this.#region = region;
      this.#routes = next;
    }
    this.#kernel.step(steps, visible);
    this.#project(offsets);
    return (this.#stats = {
      ...this.#stats,
      tick: this.#stats.tick + steps,
      visible,
      summaryBytes: 0,
    });
  }
  observe(view) {
    this.#live();
    const { visible, offsets } = this.#window(view);
    if (this.#bound && visible !== this.#stats.visible) this.#kernel.step(0, visible);
    this.#project(offsets);
    return (this.#stats = { ...this.#stats, visible, summaryBytes: 0 });
  }

  // A late async result still describes its requested tick. Never overwrite a
  // newer clock, view or report with it.
  #summarize(report, base, closed, region) {
    if (report.length !== (this.#count / this.#width) * 8)
      throw Error('GPU lane report out of sync');
    let moving = 0,
      waiting = 0,
      stranded = 0,
      delivered = 0,
      rerouted = 0,
      occupants = 0,
      violations = 0;
    for (let i = 0; i < report.length; i += 8) {
      if (report[i + 7] !== (i === region * 8 ? closed + 1 : 0))
        throw Error('GPU lane report out of sync');
      moving += report[i];
      waiting += report[i + 1];
      stranded += report[i + 2];
      delivered += report[i + 3];
      rerouted += report[i + 4];
      occupants += report[i + 5];
      violations += report[i + 6];
    }
    const stats = {
      ...base,
      moving,
      waiting,
      stranded,
      delivered,
      rerouted,
      occupants,
      violations,
      observedTick: base.tick,
      summaryBytes: report.byteLength,
    };
    if (this.#kernel && base.tick >= this.#stats.observedTick)
      this.#stats = { ...stats, tick: this.#stats.tick, visible: this.#stats.visible };
    return stats;
  }
  inspect() {
    this.#live();
    if (this.#stats.tick === 0) return this.#stats;
    return this.#summarize(this.#kernel.read(), this.#stats, this.#closed, this.#region);
  }
  async inspectAsync() {
    this.#live();
    const base = this.#stats,
      closed = this.#closed,
      region = this.#region;
    if (base.tick === 0) return base;
    return this.#summarize(await this.#kernel.readAsync(), base, closed, region);
  }
  dispose() {
    this.#kernel?.dispose();
    this.#controls = this.#view = this.#offsets = this.#regions = undefined;
    this.#kernel = this.#road = this.#boxes = this.#open = this.#routes = undefined;
  }
}
