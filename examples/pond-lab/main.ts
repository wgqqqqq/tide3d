import * as THREE from '@tide3d/three';
import { Game, levels, physics, ui, GamePanel } from '@tide3d/engine';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x105467);
const camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.1, 60);
camera.position.set(0, 7.8, 7);
camera.lookAt(0, 0, 0.22);
const game = new Game({ systems: [levels, physics, ui], scene, camera, panelInput: true, touch: true,
  keys: { KeyQ: 'small', KeyE: 'large' } });

game.levels.add('frog-pond', level => {
  const sun = new THREE.DirectionalLight(0xffecc9, 2.35);
  sun.position.set(-4, 9, 4);
  level.add(sun, new THREE.AmbientLight(0xcbeaff, 1.55));
  const tau = Math.PI * 2;
  const sphere = level.own(new THREE.SphereGeometry(1, 16, 12));
  const leaf = level.own(new THREE.CylinderGeometry(1, 0.98, 1, 30, 1, false, 0.38, tau - 0.38));
  const ring = level.own(new THREE.TorusGeometry(1, 0.018, 6, 48));
  const colors = new Map<number, THREE.MeshStandardMaterial>();
  function shape(parent: THREE.Object3D, color: number, x: number, y: number, z: number,
                 w: number, h = w, d = w, geometry: THREE.BufferGeometry = sphere) {
    if (!colors.has(color)) colors.set(color, level.own(new THREE.MeshStandardMaterial({ color })));
    const mesh = new THREE.Mesh(geometry, colors.get(color)!);
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    parent.add(mesh);
    return mesh;
  }
  const pond = level.root;
  shape(pond, 0x106779, 0, -0.3, 0, 25, 0.29, 25);
  function pad(x: number, z: number, r: number) {
    const ripple = shape(pond, 0x489ba0, x, 0, z, 1, 1, 1, ring);
    ripple.rotation.x = Math.PI / 2;
    ripple.scale.setScalar(r * 1.12);
    shape(pond, 0x338460, x, 0.045, z, r, 0.11, r, leaf).rotation.y = x + z;
    shape(pond, 0xb7f7dc, x - r * 0.52, 0.14, z - r * 0.46, r * 0.07);
  }
  for (const [x, z, r] of [[-5, 1.8, 0.62], [-1, -3, 1.15], [0.55, -2.65, 0.48],
    [4.4, -2.2, 0.75], [4, 2.1, 0.53], [-2.7, 2.3, 0.42]]) pad(x, z, r);

  pad(-3.45, 0, 1.24);
  const frog = new THREE.Group();
  frog.position.set(-3.45, 0.84, 0);
  level.add(frog);
  shape(frog, 0x8aca50, -0.2, -0.18, 0, 0.75, 0.55, 0.7);
  shape(frog, 0xdff880, 0.3, -0.25, 0, 0.48, 0.42, 0.54);
  shape(frog, 0xa6de49, 0.15, 0.13, 0, 0.67, 0.44, 0.83);
  for (const side of [-1, 1]) {
    shape(frog, 0x69ac43, -0.44, -0.48, side * 0.58, 0.53, 0.27, 0.33);
    shape(frog, 0xff847b, 0.3, 0.14, side * 0.78, 0.18, 0.1, 0.05);
    shape(frog, 0xfff9da, 0.23, 0.52, side * 0.48, 0.29);
    shape(frog, 0x182844, 0.37, 0.67, side * 0.48 + 0.07, 0.15);
    shape(frog, 0xffffff, 0.41, 0.8, side * 0.48 + 0.1, 0.047);
  }
  shape(frog, 0x412642, 0.78, 0, 0, 0.09, 0.13, 0.13);

  function lotus(name: string, x: number, z: number, tint: number) {
    pad(x, z, 1.1);
    shape(pond, 0x98c54d, x, 0.41, z, 0.08, 0.38, 0.08);
    const bud = level.register(name, new THREE.Group());
    bud.position.set(x, 0.84, z);
    level.add(bud);
    const body = level.body(bud, { type: 'static', size: [0.5, 0.5, 0.5] });
    shape(bud, 0xffbd27, 0, 0.08, 0, 0.26, 0.2, 0.26);
    const petals = Array.from({ length: 10 }, (_, i) => {
      const pivot = new THREE.Group();
      pivot.rotation.y = i * tau / 10;
      bud.add(pivot);
      return shape(pivot, i % 2 ? tint : 0xfff1da, 0, 0, 0, 0.47, 0.14, 0.21);
    });
    return { name, body, petals, open: 0 };
  }
  const flowers = [lotus('Coral', 0.16, 0.98, 0xff5371), lotus('Iris', 2.55, 0, 0xa481ff)];
  const bubble = new THREE.Group();
  level.add(bubble);
  bubble.visible = false;
  shape(bubble, 0x67dcff, 0, 0, 0, 1);
  shape(bubble, 0xffffff, -0.38, 0.87, 0.22, 0.23, 0.12, 0.18);
  const splash = Array.from({ length: 12 }, () => shape(pond, 0xaafaff, 0, 0, 0, 0.07));
  const panel = new GamePanel(600, 84);
  level.mount(panel, { anchor: 'bottom', width: 0.66, margin: 0.045 });
  const ink = 0x102c3c;
  function paint(status: string) {
    panel.clear().rect(0, 0, 600, 84, ink)
      .text('FROG POND', 20, 14, { scale: 4, color: 0xfff3ce })
      .text(status, 20, 55, { scale: 2, color: 0x8ce9cf })
      .button('small', 248, 10, 166, 64, { label: 'Q  SMALL', scale: 3, color: ink, background: 0xcbbeff })
      .button('large', 424, 10, 166, 64, { label: 'E  LARGE', scale: 3, color: ink, background: 0xff9e99 });
  }
  paint('PICK A BUBBLE');
  const origin = new THREE.Vector3(-2.05, 0.84, 0);
  let radius = 0, distance = 0, shots = 0, launch = -100, arrival = -100;
  let target: ReturnType<typeof lotus> | undefined;
  let contact: THREE.Vector3 | undefined;
  function blow(r: number) {
    const hit = game.physics.sweepSphere(origin, r, [1, 0, 0], { maxDistance: 6 });
    target = flowers.find(f => f.body === hit?.body);
    contact = hit?.point;
    distance = hit?.distance ?? 6;
    radius = r;
    shots++;
    launch = game.tick;
    arrival = launch + Math.ceil(distance * 10);
    paint('BUBBLE AWAY');
  }
  level.onInput('small', () => blow(0.22));
  level.onInput('large', () => blow(0.9));
  level.onTick(({ tick }) => {
    const age = tick - arrival;
    bubble.visible = age < 0;
    bubble.scale.setScalar(radius);
    bubble.position.copy(origin);
    bubble.position.x += Math.min(distance, (tick - launch) / 10);
    frog.scale.y = 1 + Math.sin(tick * 0.09) * 0.025 - 0.15 * Math.max(0, 1 - (tick - launch) / 12);
    if (age === 0) paint(target ? target.name.toUpperCase() + ' BLOOMS' : 'MISSED');
    for (const f of flowers) {
      f.open = THREE.MathUtils.clamp(f.open + (age >= 0 && f === target ? 0.065 : -0.08), 0, 1);
      f.petals.forEach((p, i) => {
        const angle = 1.28 - f.open * (i % 2 ? 1.18 : 0.89);
        p.rotation.z = angle;
        p.position.set(0.47 * Math.cos(angle), 0.47 * Math.sin(angle) - 0.16, 0);
      });
    }
    splash.forEach((drop, i) => {
      drop.visible = !!contact && age >= 0 && age < 26;
      if (!drop.visible || !contact) return;
      const t = age / 26, a = i * tau / splash.length;
      drop.position.copy(contact).add(new THREE.Vector3(t * Math.cos(a), 3.6 * t * (1 - t), t * Math.sin(a)));
      drop.scale.setScalar(0.085 * (1 - t));
    });
  });
  level.inspect('lab', () => ({
    shots, radius, distance, target: target?.name ?? null, contact: contact?.toArray() ?? null,
    phase: !shots ? 'ready' : game.tick < arrival ? 'flying' : target ? 'bloom' : 'miss',
    bloom: flowers.find(f => f.open === 1)?.name ?? null,
  }));
});
game.levels.go('frog-pond');
game.start();
