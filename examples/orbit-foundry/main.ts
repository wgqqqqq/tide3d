import * as T from '@tide3d/three';
import { Bloom, Game, GamePanel, ParticleEmitter, levels, ui } from '@tide3d/engine';
import { buildYard, gold, ice, red } from './art';

const sites = [[-6, 0], [0, -5], [6, 0]] as const;
const budget = 30 * 60;
const repairTicks = 90;
const scene = new T.Scene();
const camera = new T.PerspectiveCamera(31, 16 / 9, 0.1, 90);
camera.position.set(0, 14.5, 16.5);
camera.lookAt(0, 0.35, 0);
const game = new Game({
  scene, camera, systems: [levels, ui], touch: true, panelInput: true,
  keys: { KeyA: 'left', KeyD: 'right', KeyW: 'up', KeyS: 'down', KeyF: 'repair' },
});
game.postProcess = new Bloom({ samples: 4, threshold: 0.75, strength: 0.53 });

function launch() {
  return {
    phase: 'ready' as 'ready' | 'flight' | 'won' | 'lost',
    x: 0, z: 4, yaw: 0, age: 0, hits: 0, shield: 0,
    cargo: -1, delivered: [] as number[],
    fault: 0, repair: 0, fixed: false, surges: 0, lastHit: 0,
  };
}

game.levels.add('orbit', level => {
  const { tug, freight, mines, sentries, reactor, beacon, gyro, core } = buildYard(scene, level, sites);
  const sparks = level.own(new ParticleEmitter(level.root, {
    seed: 71, color: 0xffde81, size: 0.09, speed: 3.8, lift: 1.7, lifetime: 0.84,
  }));
  const trail = level.own(new ParticleEmitter(level.root, {
    seed: 72, color: ice, size: 0.054, speed: 0.44, gravity: -1, lift: 0, lifetime: 0.38,
  }));
  const score = new GamePanel(288, 74);
  const timer = new GamePanel(164, 74);
  const order = new GamePanel(464, 52);
  const warning = new GamePanel(304, 74);
  const retry = new GamePanel(114, 52).button('restart', 0, 0, 114, 52,
    { label: 'R RESET', scale: 2, color: 0xc4d4f6, background: 0x151c38 });
  level.mount(score, { anchor: 'top-left', margin: 0.04, width: 0.24 });
  level.mount(timer, { anchor: 'top-right', margin: 0.04, width: 0.14 });
  level.mount(order, { anchor: 'bottom', margin: 0.04, width: 0.42 });
  level.mount(warning, { anchor: 'top', margin: 0.04, width: 0.26 });
  level.mount(retry, { anchor: 'bottom-right', margin: 0.04, width: 0.1 });

  let s = launch();
  const ticksLeft = () => Math.max(0, budget - s.age - (s.hits + s.surges) * 180);
  const near = (x: number, z: number, r = 1.35) => Math.hypot(x - s.x, z - s.z) <= r;
  const canRepair = () => s.phase === 'flight' && s.fault > 0 && !s.repair && near(0, 0);
  const quarry = () => sites.findIndex(([x, z], i) => !s.delivered.includes(i) && near(x, z));
  const hazard = (side: number) => {
    const angle = 0.53 + s.age * Math.PI / 262;
    return { x: side * Math.sin(angle) * 3.45, z: side * Math.cos(angle) * 3.45 };
  };
  level.inspect('orbit', () => ({ ...s, ticksLeft: ticksLeft(), sparks: sparks.count }));

  function fly(delta: number) {
    const [x, z] = game.input.axis();
    const interact = game.input.pressed('interact');
    if (s.phase === 'ready' && (x || z || interact)) s.phase = 'flight';
    if (s.phase !== 'flight') return;
    s.age++;
    if (s.shield) s.shield--;
    if (!ticksLeft()) {
      s.phase = 'lost';
      return;
    }
    // A repair locks the tug at the core. The clock and sentries keep advancing.
    if (canRepair() && game.input.pressed('repair')) s.repair = repairTicks;
    if (s.repair) {
      if (--s.repair === 0) {
        s.fixed = true;
        s.fault = 0;
        sparks.burst(new T.Vector3(0, 1, 0), 64);
      }
      return;
    }
    if (s.fault) s.fault--;
    if (x || z) s.yaw = Math.atan2(-x, -z);
    s.x = T.MathUtils.clamp(s.x + 6 * delta * x, -7.5, 7.5);
    s.z = T.MathUtils.clamp(s.z + 6 * delta * z, -5.5, 4.5);
    if (!s.shield && sentries.some(({ side }) => {
      const p = hazard(side);
      return near(p.x, p.z, 0.86);
    })) {
      s.shield = 75;
      s.hits++;
      if (s.fault) s.surges++;
      s.lastHit = s.fault ? 6 : 3;
      sparks.burst(new T.Vector3(s.x, 1.6, s.z), 18);
    }
    if (!ticksLeft()) {
      s.phase = 'lost';
      return;
    }
    trail.rate = x || z ? 40 : 0;
    if (!interact) return;
    if (s.cargo < 0) {
      s.cargo = quarry();
      if (s.cargo >= 0) sparks.burst(new T.Vector3(s.x, 1, s.z), 32);
    } else if (near(0, 0)) {
      s.delivered.push(s.cargo);
      s.cargo = -1;
      if (s.delivered.length === 1) s.fault = 180;
      if (s.delivered.length === sites.length) s.phase = 'won';
      sparks.burst(new T.Vector3(0, 1, 0), s.phase === 'won' ? 96 : 48);
    }
  }

  let previous = '', unmountRepair: (() => void) | undefined;
  function faultDisplay() {
    warning.clear();
    if (canRepair() && !unmountRepair) {
      const button = new GamePanel(218, 52).button('repair', 0, 0, 218, 52,
        { label: 'F REPAIR 1.5S', scale: 2, color: 0xffffff, background: 0x186b71 });
      unmountRepair = level.mount(button, { anchor: 'bottom-left', margin: 0.04, width: 0.2 });
    } else if (!canRepair() && unmountRepair) {
      unmountRepair();
      unmountRepair = undefined;
    }
    if (!s.fault || s.phase !== 'flight') return;
    warning.rect(0, 0, 304, 74, s.repair ? 0x105457 : 0x742038);
    if (s.repair) {
      warning.text('REPAIRING', 152, 14, { align: 'center', scale: 3, color: ice })
        .rect(16, 50, 272, 8, 0x183548)
        .rect(16, 50, Math.round(272 * (1 - s.repair / repairTicks)), 8, ice);
    } else {
      warning.text('POWER FAULT ' + Math.ceil(s.fault / 60) + 'S', 152, 10, { align: 'center', scale: 3 })
        .text('HITS COST 6S', 152, 46, { align: 'center', scale: 2, color: gold });
    }
  }
  function instruments() {
    const count = s.delivered.length;
    const seconds = Math.ceil(ticksLeft() / 60);
    const alert = s.phase === 'flight' && s.shield > 32;
    const prompt = s.phase === 'won' ? 'CORE ONLINE   /   R REPLAY'
      : s.phase === 'lost' ? 'OUT OF TIME   /   R RETRY'
      : s.phase === 'ready' ? 'WASD  FLY    E  LOAD AMBER'
      : s.repair ? 'DOCKED   /   HOLD POSITION'
      : canRepair() ? 'REPAIR OR KEEP FLYING'
      : s.cargo >= 0 ? (near(0, 0) ? 'E  DEPOSIT ORE' : 'RETURN TO CENTRAL CORE')
      : quarry() >= 0 ? 'E  LOAD ORE' : 'FLY TO AMBER ORE';
    const key = [count, seconds, alert, prompt, Math.ceil(s.fault / 60), s.repair].join('/');
    if (key === previous) return;
    previous = key;
    faultDisplay();
    score.clear().rect(0, 0, 288, 74, 0x10162e).rect(0, 0, 5, 74, ice)
      .text('ORBIT FOUNDRY', 19, 11, { scale: 3, color: 0xf1faff })
      .text('CORE   ' + count + ' / ' + sites.length, 19, 46, { scale: 2, color: ice });
    for (let i = 0; i < sites.length; i++) {
      score.rect(184 + i * 30, 46, 24, 14, i < count ? ice : 0x313e5f);
    }
    const urgent = seconds < 7 || alert;
    timer.clear().rect(0, 0, 164, 74, 0x10162e)
      .text(alert ? 'HIT  -' + s.lastHit + 'S' : 'TIME LEFT', 82, 10, { scale: 2, align: 'center', color: urgent ? red : 0xbcc8e2 })
      .text(String(seconds) + ' S', 82, 34, { scale: 4, align: 'center', color: urgent ? red : 0xffffff });
    const accent = s.phase === 'lost' ? red : s.cargo >= 0 || s.phase === 'won' ? ice : gold;
    order.clear().rect(0, 0, 464, 52, 0x10162e).rect(0, 0, 464, 3, accent)
      .text(prompt, 232, 17, { scale: 3, gap: 2, align: 'center', color: accent });
  }

  function present() {
    const t = s.age / 60;
    tug.position.set(s.x, 1.63 + 0.07 * Math.sin(4 * t), s.z);
    tug.rotation.y = s.yaw;
    freight.visible = s.cargo >= 0;
    const tint = s.phase === 'lost' ? red : s.phase === 'won' ? 0xfdf184
      : s.repair ? ice : s.fault || s.shield > 52 ? red : s.cargo >= 0 ? gold : ice;
    beacon.intensity = s.fault ? 9 + 5 * Math.sin(9 * t) : 7;
    beacon.color.setHex(tint);
    reactor.emissive.setHex(tint);
    gyro.rotation.y = 1.4 * t;
    core.scale.setScalar(0.34 + 0.07 * s.delivered.length + 0.02 * Math.sin(5 * t));
    mines.forEach(({ stripe, ore, light }, i) => {
      ore.visible = s.cargo !== i && !s.delivered.includes(i);
      ore.position.y = 1.03 + Math.sin(3 * t + i) * 0.13;
      ore.rotation.y = t * 1.72 + i;
      light.color.setHex(ore.visible ? gold : ice);
      stripe.emissive.setHex(ore.visible ? gold : ice);
    });
    for (const { side, body } of sentries) {
      const p = hazard(side);
      body.position.set(p.x, 1.18, p.z);
      body.rotation.y = 3 * t;
    }
    instruments();
  }

  level.onTick(({ delta }) => {
    trail.rate = 0;
    if (game.input.pressed('restart')) {
      s = launch();
      sparks.clear();
      trail.clear();
    } else {
      fly(delta);
    }
    present();
    trail.position.copy(tug.position);
    trail.update(delta);
    sparks.update(delta);
  });
  present();
});
game.levels.go('orbit');
game.start();
