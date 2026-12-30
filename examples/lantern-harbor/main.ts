import * as T from '@tide3d/three';
import { Game, GamePanel, levels, ui } from '@tide3d/engine';
import { Delivery, NetworkFlow, RoadNetwork } from '@tide3d/engine/kits';
import { traveller } from '../beacon-isles/art';
import { harbor, van } from './harbor';

const scene = new T.Scene();
const camera = new T.PerspectiveCamera(45, 1.6, 0.1, 180);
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
  const flow = level.own(
    new NetworkFlow(roads, {
      gap: 2.3,
      offset: 0.615,
      agents: [
        { from: 0, to: 1, goal: 3, speed: 2.4 },
        { from: 3, to: 2, goal: 0, speed: 2.6 },
        { from: 1, to: 2, goal: 3, speed: 3.2 },
      ],
    }),
  );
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
  const animate = harbor(level, roads);
  const hero = traveller();
  hero.node.position.set(-2, 0, 4.7);
  level.add(level.register('keeper', hero.node));
  const fleet = [0xee5c34, 0x13bca5, 0xffb01f].map((c, i) => level.register('truck-' + i, van(c)));
  const marker = new T.Mesh(
    new T.ConeGeometry(0.23, 0.42, 4),
    new T.MeshBasicMaterial({ color: 0xfff49c }),
  );
  marker.rotation.x = Math.PI;
  level.add(marker, ...fleet);
  let selected = -1,
    closed = false,
    facing = 0,
    stride = 0,
    focus = -1;
  const ray = new T.Raycaster();
  function pick(ndc: T.Vector2) {
    camera.updateMatrixWorld();
    for (const truck of fleet) truck.updateWorldMatrix(true, true);
    ray.setFromCamera(ndc, camera);
    const first = ray.intersectObjects(fleet, true)[0];
    return first ? fleet.findIndex((g) => first.object.parent === g) : -1;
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
      const id = pick(new T.Vector2(point.x, point.y));
      if (id >= 0) return id;
    }
    return -1;
  }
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
    if (id >= 0) {
      input.set('select' + id, true);
      input.set('select' + id, false);
    }
  };
  globalThis.addEventListener?.('pointerdown', click);
  level.onLeave(() => globalThis.removeEventListener?.('pointerdown', click));
  const meter = new GamePanel(198, 50);
  const controls = new GamePanel(352, 24);
  level.mount(meter, { anchor: 'top-left', width: 198 / 640, margin: 0.04 });
  level.mount(controls, { anchor: 'bottom', width: 352 / 640, margin: 0.034 });
  const white = 0xfff3d4,
    ink = 0x1c1e39,
    gold = 0xffc856;
  let last = '';
  function present() {
    const { x, z } = hero.node.position;
    const target = flow.agents[selected];
    focus += 0.054 * ((x + (target?.x ?? 0)) * 0.5 - focus);
    const zoom = Math.max(0, Math.abs(focus - x) - 4.9);
    camera.position.set(
      focus + 0.12 * x,
      5.5 + zoom * 0.35,
      14.55 + (z - 4.7) * 0.55 + zoom * 1.16,
    );
    camera.lookAt(focus, 1.56, -0.15);
    for (const agent of flow.agents) {
      const truck = fleet[agent.id];
      truck.position.set(agent.x, 0, agent.z);
      truck.rotation.y = agent.yaw;
    }
    marker.visible = !!target;
    if (target) marker.position.set(target.x, 1.69 + Math.sin(game.tick * 0.076) * 0.1, target.z);
    animate(game.tick / 60, closed, receipts > 0);
    const key = [closed, selected, target?.goal, receipts].join();
    if (key === last) return;
    last = key;
    meter.clear().rect(0, 0, 198, 50, ink).rect(0, 0, 4, 50, gold);
    meter.text(
      (receipts ? 'LANTERN LIT' : 'OIL IN TRANSIT') + (closed ? '  /  DETOUR' : '  /  CLEAR'),
      13,
      9,
      { scale: 1, color: gold },
    );
    const goal = target?.goal === 3 ? 'EAST DEPOT' : target?.goal === 0 ? 'WEST DEPOT' : 'BRIDGE';
    meter.text(target ? '0' + (selected + 1) + '  ' + goal : 'TAP A TANKER', 14, 25, {
      scale: 2,
      color: white,
    });
    controls.clear().rect(0, 0, 352, 24, ink);
    controls.text('WASD  WALK', 10, 9, { scale: 1, color: white });
    controls.button('next', 83, 0, 95, 24, {
      label: 'C  NEXT CAR',
      scale: 1,
      background: 0x383956,
      color: white,
    });
    controls.button('bridge', 179, 0, 173, 24, {
      label: closed ? 'SPACE  OPEN BRIDGE' : 'SPACE  CLOSE BRIDGE',
      scale: 1,
      background: closed ? 0xd44438 : gold,
      color: closed ? white : ink,
    });
  }
  level.inspect('harbor', () => {
    const agent = flow.agents[selected];
    return {
      x: Math.round(hero.node.position.x * 100),
      z: Math.round(hero.node.position.z * 100),
      facing,
      receipts,
      stock: delivery.stock('east'),
      arrival: delivery.arrival('oil') ?? null,
      selected,
      goal: agent?.goal ?? null,
      closed,
      rerouted: flow.stats.rerouted,
      violations: flow.stats.violations,
      vehicles: flow.agents.map((a) => [
        a.id,
        a.from,
        a.to,
        a.goal,
        Math.round(a.x * 100),
        Math.round(a.z * 100),
      ]),
    };
  });
  level.onTick(({ delta }) => {
    if (input.pressed('bridge')) closed = !closed;
    if (input.pressed('scan')) selected = scan();
    if (input.pressed('next')) selected = (selected + 1) % fleet.length;
    for (let i = 0; i < fleet.length; i++) if (input.pressed('select' + i)) selected = i;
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
    flow.step(closed ? 1 : -1);
    // This view requests the whole fleet. Its ID-ordered snapshot never drops a vehicle.
    if (delivery.observe(flow.stats.tick, 'oil', 'truck-0', flow.agents[0])) receipts++;
    present();
  });
  present();
});
game.levels.go('lantern-harbor');
game.start();
