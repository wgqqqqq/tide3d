import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import {
  CatmullRomCurve3,
  LineCurve3,
  Object3D,
  Vector3,
} from '../../target/tide3d-three/index.js';

const hook = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return {
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
      shortCircuit: true,
    };
  },
});
const { Route } = await import('./route.js');
hook.deregister();

const v = (x, y, z) => new Vector3(x, y, z);
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, a + ' differs from ' + b);
const same = (a, b, eps) => close(a.distanceTo(b), 0, eps);

function loop(scale = 1) {
  const curve = new CatmullRomCurve3(
    [v(0, 0, 0), v(0, 1, -4), v(3, 2, -5), v(6, 0, -1), v(7, 0, 2), v(1, 0, 3)].map((p) =>
      p.multiplyScalar(scale),
    ),
    true,
  );
  curve.arcLengthDivisions = 2000;
  return curve;
}

test('slope, local offsets and -Z facing match the same clamped open path', () => {
  const route = new Route(new LineCurve3(v(0, 0, 0), v(0, 3, -4)), { segments: 1 });
  const f = route.frame(2.5);
  close(route.length, 5);
  same(f.forward, v(0, 0.6, -0.8));
  same(f.right, v(1, 0, 0));
  same(f.point(2, 1.5, -1), v(2, 3.6, -2.8));
  same(route.center(-10), v(0, 0, 0));
  same(route.frame(22).position, v(0, 3, -4));
  close(route.gap(-2, 8), -5);
  const object = route.pose(new Object3D(), f.s, -3, 2);
  same(object.position, f.point(-3, 2));
  same(v(0, 0, -1).applyQuaternion(object.quaternion), f.forward);
  const hit = route.nearest(f.point(-1.75));
  close(hit.s, f.s);
  close(hit.distance, 1.75);
  close(hit.x, -1.75);
  same(hit.position, f.position);
});

test('loop seam, accumulated laps, signed half turn and immutable sampling source', () => {
  const curve = loop();
  const route = new Route(curve, { segments: 1600, tangentStep: 1 });
  const L = route.length;
  assert.ok(route.closed);
  close(L, curve.getLength());
  same(route.center(-5 * L - 1), route.center(L - 1));
  same(route.frame(L).forward, route.frame(0).forward);
  same(route.frame(-1e-6).forward, route.frame(1e-6).forward, 1e-5);
  close(route.gap(0.2, -0.3 + 3 * L), 0.5);
  close(route.gap(L - 1, 1), -2);
  close(route.gap(0.5 * L, 0), -0.5 * L);
  const expected = curve.getPointAt(0.25);
  curve.points[2].set(500, 9, -5);
  route.center(L / 4).set(0, 0, 0);
  same(route.center(L / 4), expected);
});

test('continuous 3D nearest point and batch placement across scales and the seam', () => {
  for (const scale of [0.25, 1, 70]) {
    const curve = loop(scale);
    const route = new Route(curve, { segments: 2000 });
    const L = route.length;
    const stations = [];
    route.each({ count: 8, start: -0.037 * L }, (f, index) => {
      stations.push(f.s);
      same(f.position, curve.getPointAt(f.s / L), 0.0001 * scale);
      close(f.forward.dot(f.right), 0);
      const obj = route.pose(new Object3D(), f.s, 0.2 * scale);
      same(obj.position, f.point(0.2 * scale));
      same(v(0, 0, -1).applyQuaternion(obj.quaternion), f.forward);
      const hit = route.nearest(obj.position);
      close(route.gap(hit.s, (index * L) / 8 - 0.037 * L), 0, 0.002 * scale);
      close(hit.x, 0.2 * scale, 0.0001 * scale);
    });
    assert.equal(stations.length, 8);
    close(route.gap(stations[0], stations.at(-1)), L / 8);
  }
});

test('diagnose degenerate input instead of feeding NaNs into scene transforms', () => {
  const flat = new LineCurve3(v(0, 0, 0), v(1, 0, 0));
  assert.throws(() => new Route(flat, { closed: true }), /endpoints/);
  assert.throws(() => new Route(flat, { segments: 0 }), /segment/);
  assert.throws(() => new Route(loop(), { tangentStep: 200 }), /tangentStep/);
  assert.throws(() => new Route(new LineCurve3(v(), v())), /positive route length/);
  assert.throws(() => new Route(new LineCurve3(v(), v(0, 1, 0))).frame(0), /nonvertical/);
  const route = new Route(flat);
  assert.throws(() => route.nearest(v(NaN, 0, 0)), /Vector3/);
  assert.throws(() => route.gap(0, Infinity), /finite/);
  assert.throws(() => route.each({ count: -2 }, () => {}), /count/);
});
