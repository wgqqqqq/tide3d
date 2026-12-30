import * as T from '@tide3d/three';
import { RoadNetwork, NetworkFlow } from '@tide3d/engine/kits';
import { buildCity } from './city';
import { fleet } from './traffic';
import { regionScene, overview } from './regions';
import { connect } from './host';

const scene = new T.Scene(),
  camera = new T.PerspectiveCamera(28, 1, 1, 1300);
const renderer = new T.WebGLRenderer({ antialias: true });
document.body.appendChild(renderer.domElement);
const city = buildCity(scene, 42);
const road = RoadNetwork.grid(9, 9, 20);
const bridge = road.edges.findIndex(([from, to]) => from === 40 && to === 41);
const local = { minX: -63, minZ: -63, maxX: 63, maxZ: 63 };
const agents = Array.from({ length: 100 }, (_, i) => {
  const [from, to] = road.edges[(i * 23) % road.edges.length];
  return {
    from,
    to,
    progress: 4 + (i % 13),
    speed: 7 + (i % 5),
    goal: (from + 2 + 9 * (i % 3)) % 81,
  };
});
const start = () => new NetworkFlow(road, { agents });
const cars = fleet(scene, agents.length);
let regional: ReturnType<typeof regionScene> | undefined;
let lastCount = 100;
let flow = start(),
  repairs = 0,
  won = false,
  wasClosed = false,
  wasZoom = false;

connect(renderer, (controls, steps, aspect, observe) => {
  const { closed, night, zoom, reset } = controls;
  const count = controls.count ?? 100;
  const changedScale = lastCount !== count;
  if (reset || changedScale) {
    regional?.dispose();
    regional = count === 100 ? undefined : regionScene(scene, road, agents, count, controls);
    cars.enabled(!regional);
    lastCount = count;
    flow.dispose();
    flow = start();
    repairs = 0;
    won = false;
    wasClosed = false;
  }
  if (wasClosed && !closed && repairs >= 120) won = true;
  wasClosed = closed;
  if (regional) {
    const stats = regional.update(steps, closed ? bridge : -1, zoom, night, !!controls.submitAll);
    cars.barriers(closed);
    city.night(night);
    if (!zoom) overview(camera, count, aspect);
    else focus(aspect, true);
    // Manual revision and ordinary extraction are controls for the benchmark.
    if (!renderer.isTideRenderer || controls.copy || controls.live) renderer.render(scene, camera);
    else if (controls.manual)
      renderer.renderRetained(scene, camera, Number(closed) + 2 * Number(night));
    else renderer.renderRetained(scene, camera);
    // Read the GPU counters only at observation points, after submission.
    return {
      ...stats,
      ...regional.schedule(),
      ...(observe ? regional.inspect(observe) : {}),
      repairs: 0,
      won: false,
    };
  }
  const view = zoom ? local : undefined;
  const before = flow.stats.delivered;
  const changed = zoom !== wasZoom || reset !== 0;
  const stats = steps
    ? flow.advance(steps, closed ? bridge : -1, view)
    : changed
      ? flow.observe(view)
      : flow.stats;
  wasZoom = zoom;
  if (closed) repairs += stats.delivered - before;
  cars.show(flow, closed);
  city.night(night);
  focus(aspect, zoom);
  renderer.render(scene, camera);
  return { ...stats, repairs, won };
});

function focus(aspect: number, zoom: boolean) {
  camera.near = 1;
  camera.far = 1300;
  const aim = zoom ? new T.Vector3(8, 1, 0) : new T.Vector3(0, 0, 5);
  const distance = zoom ? 117 : 390 * Math.max(1, 1.22 / aspect);
  camera.aspect = aspect;
  camera.position.set(145, 229, 230).setLength(distance).add(aim);
  camera.lookAt(aim);
  camera.updateProjectionMatrix();
}
