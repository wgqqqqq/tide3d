import * as T from '@tide3d/three';
import { Game, GamePanel, levels, ui } from '@tide3d/engine';
import { Delivery, NetworkFlow, RoadNetwork } from '@tide3d/engine/kits';
import { traveller } from '../beacon-isles/art';
import { harbor, van } from './harbor';
import { promenade } from './promenade';

const scene = new T.Scene();
const camera = new T.PerspectiveCamera(45, 1.6, 0.1, 240);
const game = new Game({
  scene,
  camera,
  systems: [levels, ui],
  panelInput: true,
  keys: {
    KeyW: 'up',
    KeyS: 'down',
    KeyA: 'left',
    KeyD: 'right',
    KeyC: 'next',
    KeyE: 'scan',
    KeyP: 'people',
    KeyV: 'wide',
    KeyJ: 'west',
    KeyL: 'east',
    KeyF: 'follow',
    KeyX: 'north',
    Space: 'bridge',
  },
});
const { input } = game;

game.levels.add('lantern-harbor', (level) => {
  const roads = level.own(
    new RoadNetwork({
      nodes: [
        [-12, 0],
        [-4, 0],
        [4, 0],
        [12, 0],
        [-4, -7],
        [4, -7],
      ].map(([x, z]) => ({ x, z })),
      edges: [
        [0, 1],
        [1, 2],
        [2, 3],
        [1, 4],
        [4, 5],
        [5, 2],
      ],
    }),
  );
  const trucks = ['truck-0', 'truck-1', 'truck-2'];
  const flow = level.own(
    new NetworkFlow(roads, {
      gap: 2.3,
      offset: 0.615,
      agents: [
        { id: trucks[0], from: 0, to: 1, goal: 3, speed: 2.4 },
        { id: trucks[1], from: 3, to: 2, goal: 0, speed: 2.6 },
        { id: trucks[2], from: 1, to: 2, goal: 3, speed: 3.2 },
      ],
    }),
  );
  const crowd = promenade(level);
  const delivery = level.own(
    new Delivery({
      sites: [
        { id: 'west', ...roads.nodes[0], radius: 1.3, stock: 1 },
        { id: 'east', ...roads.nodes[3], radius: 1.3 },
      ],
      orders: [{ id: 'oil', carrier: 'truck-0', from: 'west', to: 'east', quantity: 1 }],
    }),
  );
  let receipts = 0;
  const sceneView = harbor(level, roads);
  const hero = traveller();
  hero.node.position.set(-2, 0, 4.7);
  level.add(level.register('keeper', hero.node));
  const fleet = [0xee5c34, 0x13bca5, 0xffb01f].map((c, i) => level.register(trucks[i], van(c)));
  const marker = new T.Mesh(
    new T.ConeGeometry(0.23, 0.42, 4),
    new T.MeshBasicMaterial({ color: 0xfff49c }),
  );
  marker.rotation.x = Math.PI;
  level.add(marker, ...fleet);
  let selected = '',
    wide = false,
    closed = false,
    blocked = false,
    lookout: number | undefined,
    following = false,
    facing = 0,
    stride = 0,
    focus = -1;
  const ray = new T.Raycaster();
  function pick(ndc: T.Vector2, carsOnly = false) {
    camera.updateMatrixWorld();
    for (const truck of fleet) truck.updateWorldMatrix(true, true);
    ray.setFromCamera(ndc, camera);
    const first = ray.intersectObjects(
      fleet.filter((truck) => truck.visible),
      true,
    )[0];
    const walker = carsOnly ? undefined : crowd.hit(ray);
    if (walker && (!first || walker.distance < first.distance)) return walker.id;
    return first ? trucks[fleet.findIndex((g) => first.object.parent === g)] : undefined;
  }
  // The keyboard shortcut sends a ray through the most central tank.
  function scan() {
    camera.updateMatrixWorld();
    const points = fleet.map((truck) =>
      truck.localToWorld(new T.Vector3(0, 0.65, 0.37)).project(camera),
    );
    points.sort((a, b) => Math.abs(a.x) - Math.abs(b.x));
    for (const point of points) {
      if (Math.abs(point.x) > 1 || Math.abs(point.y) > 1) continue;
      const id = pick(new T.Vector2(point.x, point.y), true);
      if (id) return id;
    }
    return '';
  }
  // Resolve hit -> stable key before the view may compact on the next tick.
  for (const key of [...trucks, ...crowd.ids])
    level.onInput('select-' + key, () => {
      selected = key;
    });
  const click = (e: PointerEvent) => {
    const rect = game.renderer?.domElement.getBoundingClientRect();
    if (!rect?.width || !rect.height || e.button > 0) return;
    const x = (e.clientX - rect.left) / rect.width,
      y = (e.clientY - rect.top) / rect.height;
    if (game.ui.hit(x, y)) return;
    const ratio = rect.width / rect.height / camera.aspect;
    const id = pick(
      new T.Vector2((x * 2 - 1) * Math.max(1, ratio), (1 - y * 2) * Math.max(1, 1 / ratio)),
    );
    if (id) {
      input.set('select-' + id, true);
      input.set('select-' + id, false);
    }
  };
  globalThis.addEventListener?.('pointerdown', click);
  level.onLeave(() => globalThis.removeEventListener?.('pointerdown', click));
  const meter = new GamePanel(198, 50);
  const controls = new GamePanel(454, 24);
  level.mount(meter, { anchor: 'top-left', width: 198 / 640, margin: 0.04 });
  level.mount(controls, { anchor: 'bottom', width: 454 / 640, margin: 0.034 });
  const white = 0xfff3d4,
    ink = 0x1c1e39,
    gold = 0xffc856;
  let last = '';
  const trackingWalker = () => selected !== '' && !trucks.includes(selected);
  const targetPose = () =>
    !selected ? undefined : (trackingWalker() ? crowd.flow : flow).get(selected);

  function present() {
    const { x, z } = hero.node.position;
    const target = targetPose();
    const walking = trackingWalker();
    const aim = (walking || following) && target ? target.x : (x + (target?.x ?? 0)) * 0.5;
    focus = lookout ?? focus + 0.054 * (aim - focus);
    const zoom =
      walking || following || lookout !== undefined ? 0 : Math.max(0, Math.abs(focus - x) - 4.9);
    const center = wide ? 0 : focus;
    sceneView.grid.update([center, 0], wide ? { near: -1, far: 2 } : undefined);
    camera.position.set(
      center + (wide || walking ? 0 : 0.12 * x),
      wide ? 36 : 5.5 + zoom * 0.35,
      wide ? 49 : 14.55 + (z - 4.7) * 0.55 + zoom * 1.16,
    );
    camera.lookAt(center, 1.56, -0.15);
    marker.scale.setScalar(wide ? 2 : 1);
    for (const agent of flow.agents) {
      const truck = fleet[trucks.indexOf(agent.key!)];
      truck.visible = sceneView.resident(sceneView.grid.cellAt(agent));
      truck.position.set(agent.x, 0, agent.z);
      truck.rotation.y = agent.yaw;
    }
    marker.visible =
      !!target &&
      (walking ? crowd.submitted(selected) : sceneView.resident(sceneView.grid.cellAt(target)));
    if (target)
      marker.position.set(
        target.x,
        (wide ? 2 : walking ? 1.13 : 1.69) + Math.sin(game.tick * 0.076) * 0.1,
        target.z,
      );
    sceneView.animate(game.tick / 60, closed, receipts > 0, blocked);
    const key = [closed, blocked, selected, target?.goal, receipts, wide, marker.visible].join();
    if (key === last) return;
    last = key;
    meter.clear().rect(0, 0, 198, 50, ink).rect(0, 0, 4, 50, gold);
    meter.text(
      (receipts ? 'LANTERN LIT' : 'OIL IN TRANSIT') +
        (blocked && closed ? '  /  BLOCKED' : blocked || closed ? '  /  DETOUR' : '  /  CLEAR'),
      13,
      9,
      { scale: 1, color: gold },
    );
    const goal = walking
      ? target?.goal === 1
        ? 'EAST'
        : 'WEST'
      : target?.goal === 3
        ? 'EAST DEPOT'
        : 'WEST DEPOT';
    const number = walking
      ? 'P' + (crowd.ids.indexOf(selected) + 1)
      : '0' + (trucks.indexOf(selected) + 1);
    meter.text(target ? number + '  ' + (marker.visible ? goal : 'OFFSITE') : 'SELECT', 14, 25, {
      scale: 2,
      color: white,
    });
    controls.clear().rect(0, 0, 454, 24, ink);
    controls.text('WASD  WALK', 10, 9, { scale: 1, color: white });
    controls.button('next', 83, 0, 95, 24, {
      label: 'C  NEXT CAR',
      scale: 1,
      background: 0x383956,
      color: white,
    });
    controls.button('people', 179, 0, 73, 24, {
      label: 'P  WALKER',
      scale: 1,
      background: 0x1d6674,
      color: white,
    });
    controls.button('wide', 253, 0, 72, 24, {
      label: wide ? 'V  NEAR' : 'V  MAP',
      scale: 1,
      background: 0x383956,
      color: white,
    });
    controls.button('bridge', 326, 0, 128, 24, {
      label: closed ? 'SPACE  OPEN BRIDGE' : 'SPACE  CLOSE BRIDGE',
      scale: 1,
      background: closed ? 0xd44438 : gold,
      color: closed ? white : ink,
    });
  }
  level.inspect('harbor', () => {
    const agent = targetPose();
    return {
      x: Math.round(hero.node.position.x * 100),
      z: Math.round(hero.node.position.z * 100),
      facing,
      receipts,
      stock: delivery.stock('east'),
      arrival: delivery.arrival('oil') ?? null,
      selected: trucks.indexOf(selected),
      tracked: selected,
      wide,
      position: agent ? [Math.round(agent.x * 100), Math.round(agent.z * 100)] : null,
      goal: agent?.goal ?? null,
      closed,
      rerouted: flow.stats.rerouted,
      violations: flow.stats.violations,
      keys: flow.agents.map((a) => a.key),
      vehicles: flow.agents.map((a) => [
        trucks.indexOf(a.key!),
        a.from,
        a.to,
        a.goal,
        Math.round(a.x * 100),
        Math.round(a.z * 100),
      ]),
    };
  });
  level.inspect('districts', () => {
    const carrier = flow.get(trucks[0])!;
    return {
      ...sceneView.inspect(),
      carrierCell: sceneView.grid.cellAt(carrier),
      carrierVisible: fleet[0].visible,
      blocked,
      stranded: flow.stats.stranded,
    };
  });
  level.inspect('promenade', crowd.inspect);
  level.onTick(({ delta }) => {
    if (input.pressed('bridge')) closed = !closed;
    if (input.pressed('north')) blocked = !blocked;
    if (input.pressed('west')) lookout = roads.nodes[0].x;
    if (input.pressed('east')) lookout = roads.nodes[3].x;
    if (input.pressed('follow')) {
      following = lookout !== undefined || !following;
      lookout = undefined;
    }
    if (input.pressed('scan')) selected = scan();
    if (input.pressed('wide')) wide = !wide;
    if (input.pressed('next')) selected = trucks[(trucks.indexOf(selected) + 1) % trucks.length];
    if (input.pressed('people')) {
      const i = crowd.ids.indexOf(selected);
      selected = i < 0 ? (crowd.scan(camera) ?? selected) : crowd.ids[(i + 1) % crowd.ids.length];
    }
    const [dx, dz] = input.axis();
    const p = hero.node.position;
    const x = T.MathUtils.clamp(p.x + dx * delta * 2.9, -10.3, 10.3);
    const z = T.MathUtils.clamp(p.z + dz * delta * 2.9, 3.91, 5.62);
    const distance = Math.hypot(x - p.x, z - p.z);
    if (distance > 0) {
      hero.node.rotation.y = Math.atan2(dx, dz);
      facing = Math.round(hero.node.rotation.y * 100);
      stride += distance * 5;
    }
    hero.unit.position.y = distance > 0 ? 0.082 * Math.abs(Math.sin(stride)) : 0;
    p.set(x, 0, z);
    flow.step(blocked ? (closed ? [1, 4] : 4) : closed ? 1 : -1);
    crowd.step(lookout ?? focus, Math.max(14, camera.aspect * 9), wide);
    if (delivery.observe(flow.stats.tick, 'oil', 'truck-0', flow.get('truck-0')!)) receipts++;
    present();
  });
  present();
});
game.levels.go('lantern-harbor');
game.start();
