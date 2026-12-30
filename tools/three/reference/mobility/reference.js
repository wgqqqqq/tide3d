// Browser control. Only the two games' public call sites are implemented here.
// The control bundles upstream three.js r188, this module and an independent JS solver.
import * as T from 'three';
import { Kernel } from './js-kernel.js';
export { GamePanel, Game } from './reference-host.js';
// The independent host always implements these systems. Accept the game's selectors.
export const ui = 'ui', audio = 'audio';
export class Route {
  constructor(curve, { segments = 512, tangentStep = curve.getLength() / segments } = {}) {
    this.length = curve.getLength();
    this.closed = curve.closed;
    this.points = curve.getSpacedPoints(segments);
    this.segments = segments;
    this.tangentStep = tangentStep;
  }
  wrap(s) {
    const x = s % this.length;
    return x < 0 ? x + this.length : x;
  }
  center(s) {
    const t = (this.wrap(s) * this.segments) / this.length;
    const i = Math.min(this.segments - 1, Math.floor(t));
    return this.points[i].clone().lerp(this.points[i + 1], t - i);
  }
  gap(a, b) {
    const d = this.wrap(a) - this.wrap(b),
      h = this.length * 0.5;
    return d >= h ? d - this.length : d < -h ? d + this.length : d;
  }
  frame(s) {
    const p = this.center(s),
      f = this.center(s + this.tangentStep)
        .sub(this.center(s - this.tangentStep))
        .normalize();
    const right = new T.Vector3(-f.z, 0, f.x).normalize();
    return {
      s: this.wrap(s),
      position: p,
      forward: f,
      right,
      yaw: Math.atan2(-f.x, -f.z),
      pitch: Math.atan2(f.y, Math.hypot(f.x, f.z)),
      point(x = 0, y = 0, z = 0) {
        const q = p.clone().addScaledVector(right, x).addScaledVector(f, -z);
        q.y += y;
        return q;
      },
    };
  }
  pose(obj, s, x = 0, height = 0, slip = 0) {
    const f = this.frame(s);
    obj.position.copy(f.point(x, height));
    obj.rotation.set(f.pitch, f.yaw + slip, 0, 'YXZ');
    return obj;
  }
  each({ count, start = 0, span = this.length }, fn) {
    for (let i = 0; i < count; i++) fn(this.frame(start + (span * i) / count), i);
  }
}
export function followRoute(camera, route, s, x = 0, options = {}) {
  const {
    offset = 0,
    height = 3,
    distance = 7,
    lead = 0,
    ahead = 8,
    targetHeight = 0.5,
    turn = 1,
  } = options;
  const here = route.frame(s),
    next = route.frame(s + ahead);
  camera.position.copy(here.point(x + offset, height, distance));
  camera.lookAt(here.point(x, targetHeight, -ahead).lerp(next.point(x + lead, targetHeight), turn));
  return camera;
}
export class Flow {
  constructor({
    length,
    offset = 1.8,
    gap = 4.5,
    acceleration = 8,
    changeSeconds = 0.75,
    zone = { start: 0, end: length, side: 1 },
    agents,
    view,
  }) {
    const rows = agents.flatMap(({ s, side, cruise, speed = 0 }) => [s, side, cruise, speed]);
    this.n = length;
    this.kernel = new Kernel(
      new Float64Array([
        length,
        offset,
        gap,
        acceleration,
        changeSeconds,
        zone.start,
        zone.end,
        zone.side,
      ]),
      new Float64Array(rows),
    );
    this.observe(view);
  }
  observe({ start = 0, span = this.n } = {}) {
    const packet = this.kernel.read(start, span);
    const [tick, passes, changes, waiting, violations] = packet;
    this.agents = [];
    this.matrixCache = null;
    for (let j = 5; j < packet.length; j += 6) {
      this.agents.push({
        id: packet[j],
        s: packet[j + 1],
        x: packet[j + 2],
        speed: packet[j + 3],
        side: packet[j + 4],
        braking: !!packet[j + 5],
      });
    }
    return (this.stats = {
      tick,
      passes,
      changes,
      waiting,
      violations,
      visible: this.agents.length,
    });
  }
  step(closed = false, view) {
    this.kernel.step(closed);
    return this.observe(view);
  }
  sync(mesh, route) {
    if (!this.matrixCache || route !== this.route) {
      this.route = route;
      this.matrixCache = new Float32Array(16 * this.agents.length);
      const o = new T.Object3D();
      this.agents.forEach((a, i) => {
        route.pose(o, a.s, a.x).updateMatrix();
        o.matrix.toArray(this.matrixCache, i * 16);
      });
    }
    mesh.count = this.agents.length;
    mesh.instanceMatrix.array.set(this.matrixCache);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.boundingSphere = mesh.boundingBox = null;
    return mesh.count;
  }
  dispose() {
    this.kernel = null;
  }
}
