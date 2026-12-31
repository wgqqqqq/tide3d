import * as THREE from '@tide3d/three';
import {
  Game,
  GamePanel,
  Bloom,
  SkyDome,
  ParticleEmitter,
  levels,
  ui,
  audio,
} from '@tide3d/engine';
import {
  BEACONS,
  RULES,
  createState,
  directionWords,
  rating,
  relativeBearing,
  startRun,
  stepFlight,
  targetBeacon,
  type FlightEvent,
  type FlightInput,
} from './flight';
import { buildHarbor } from './world';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x040916);
scene.fog = new THREE.FogExp2(0x0b1a2e, 0.0064);

const camera = new THREE.PerspectiveCamera(56, 16 / 9, 0.1, 360);
camera.position.set(5.6, 4.7, 85.4);

const game = new Game({
  scene,
  camera,
  systems: [levels, ui, audio],
  panelInput: true,
  keys: {
    ArrowLeft: 'left',
    KeyA: 'left',
    ArrowRight: 'right',
    KeyD: 'right',
    ArrowUp: 'up',
    KeyW: 'up',
    ArrowDown: 'down',
    KeyS: 'down',
    Space: 'boost',
    ShiftLeft: 'boost',
    ShiftRight: 'boost',
    KeyE: 'boost',
    KeyR: 'restart',
    Enter: 'start',
  },
});

const C = {
  bg: 0x06121d,
  panel: 0x0b2130,
  line: 0x1b3d51,
  dim: 0x85b1c2,
  dim2: 0x527f92,
  cream: 0xf6eedb,
  jade: 0x5bffe4,
  amber: 0xffb350,
  coral: 0xff6f62,
  gold: 0xffd28a,
  ink: 0x06121d,
};

const HUD_W = 680;
const HUD_H = 96;

function formatTime(seconds: number): string {
  return (Math.floor(Math.max(0, seconds) * 10) / 10).toFixed(1);
}

game.levels.add('harbor', (level) => {
  // Atmosphere and final image. Bloom is owned by the level and composited after the HUD.
  const sky = level.own(
    new SkyDome(game.scene, camera, {
      zenith: 0x030713,
      horizon: 0x1a2c4c,
      ground: 0x050a14,
    }),
  );
  const bloom = level.own(new Bloom({ threshold: 0.68, strength: 1.05, radius: 1.2, samples: 1 }));
  game.postProcess = bloom;

  const harbor = buildHarbor();
  level.add(harbor.root, harbor.aircraft.root);
  level.register('player', harbor.aircraft.root, ['player']);

  // Short synthesized cues: no external audio assets and no host-specific code.
  game.audio.define('patrol-start', { frequency: 392, endFrequency: 784, duration: 0.24, volume: 0.16 });
  game.audio.define('patrol-collect', { frequency: 880, endFrequency: 1760, duration: 0.2, volume: 0.19 });
  game.audio.define('patrol-hit', { frequency: 170, endFrequency: 52, duration: 0.3, volume: 0.27 });
  game.audio.define('patrol-warn', { frequency: 466, endFrequency: 466, duration: 0.1, volume: 0.1 });
  game.audio.define('patrol-win', { frequency: 523, endFrequency: 1047, duration: 0.55, volume: 0.22 });
  game.audio.define('patrol-lose', { frequency: 330, endFrequency: 82, duration: 0.55, volume: 0.22 });

  const pickupFx = level.own(
    new ParticleEmitter(harbor.root, {
      capacity: 512,
      color: 0xffc45a,
      size: 0.13,
      speed: 6.2,
      lift: 1.8,
      gravity: -3.6,
      lifetime: 0.9,
      rate: 0,
      seed: 17,
    }),
  );
  const hitFx = level.own(
    new ParticleEmitter(harbor.root, {
      capacity: 384,
      color: 0xff6a45,
      size: 0.12,
      speed: 8.0,
      lift: 1.4,
      gravity: -9.0,
      lifetime: 0.6,
      rate: 0,
      seed: 29,
    }),
  );
  const trailFx = level.own(
    new ParticleEmitter(harbor.root, {
      capacity: 512,
      color: 0x63e8ff,
      size: 0.085,
      speed: 0.6,
      lift: 0.3,
      gravity: 0.35,
      lifetime: 0.5,
      rate: 0,
      seed: 43,
    }),
  );

  // Panels. Registration order is also hit priority: modal is deliberately last.
  const hudPanel = new GamePanel(HUD_W, HUD_H);
  const bannerPanel = new GamePanel(560, 44);
  const padPanel = new GamePanel(308, 76);
  const actionPanel = new GamePanel(232, 76);
  const modalPanel = new GamePanel(680, 470);

  level.mount(hudPanel, {
    anchor: 'top',
    width: 0.68,
    margin: { top: 0.018, left: 0.04, right: 0.04 },
  });
  level.mount(bannerPanel, {
    anchor: 'top',
    width: 0.46,
    margin: { top: 0.215, left: 0.05, right: 0.05 },
  });
  level.mount(padPanel, {
    anchor: 'bottom-left',
    width: 0.27,
    margin: { left: 0.028, bottom: 0.03 },
  });
  level.mount(actionPanel, {
    anchor: 'bottom-right',
    width: 0.215,
    margin: { right: 0.028, bottom: 0.03 },
  });
  level.mount(modalPanel, {
    anchor: 'center',
    width: 0.62,
    margin: 0.025,
  });

  const state = createState('title');
  let worldClock = 0;
  let boostVisual = 0;
  let bannerTimer = 0;
  let bannerActive = false;
  let hudSig = '';
  let humKey = 'off';
  let rendererReady = false;

  // Camera scratch vectors and state.
  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  const camTarget = new THREE.Vector3();
  const lookTarget = new THREE.Vector3();
  const tmpVec = new THREE.Vector3();
  let camInit = false;
  let fovCurrent = 52;

  function showBanner(text: string, kind: 'danger' | 'warn' | 'info', seconds = 1.7): void {
    const bg = kind === 'danger' ? 0x4a1420 : kind === 'warn' ? 0x3f2c0c : 0x0f3440;
    const accent = kind === 'danger' ? C.coral : kind === 'warn' ? C.amber : C.jade;
    const fg = kind === 'warn' ? 0xffe1ae : 0xf9f3e4;
    bannerPanel.clear();
    bannerPanel.rect(0, 0, 560, 44, bg);
    bannerPanel.rect(0, 0, 560, 3, accent);
    bannerPanel.rect(0, 41, 560, 3, 0x06121d);
    bannerPanel.text(text, 280, 17, { scale: 2, color: fg, align: 'center', maxWidth: 528 });
    bannerTimer = seconds;
    bannerActive = true;
  }

  function hideBanner(): void {
    bannerPanel.clear();
    bannerTimer = 0;
    bannerActive = false;
  }

  function renderControls(): void {
    const button = { hold: true, scale: 2, color: 0xeafcff, background: 0x16384c };
    padPanel.clear();
    padPanel.rect(0, 0, 308, 76, C.bg);
    padPanel.rect(0, 0, 308, 2, 0x2c6078);
    padPanel.button('left', 6, 10, 70, 58, { ...button, label: 'LEFT' });
    padPanel.button('up', 81, 10, 70, 58, { ...button, label: 'UP', background: 0x16414c });
    padPanel.button('down', 156, 10, 70, 58, { ...button, label: 'DOWN', background: 0x16414c });
    padPanel.button('right', 231, 10, 70, 58, { ...button, label: 'RIGHT' });

    actionPanel.clear();
    actionPanel.rect(0, 0, 232, 76, C.bg);
    actionPanel.rect(0, 0, 232, 2, C.amber);
    actionPanel.button('boost', 6, 10, 120, 58, {
      label: 'BOOST',
      hold: true,
      scale: 3,
      background: C.amber,
      color: C.bg,
    });
    actionPanel.button('restart', 131, 10, 95, 58, {
      label: 'RESTART',
      scale: 2,
      background: 0x1b3a4c,
      color: 0xeafcff,
    });
  }

  function hideControls(): void {
    padPanel.clear();
    actionPanel.clear();
  }

  function renderHud(target: number): void {
    const p = hudPanel;
    p.clear();
    p.rect(0, 0, HUD_W, HUD_H, C.bg);
    p.rect(0, 0, HUD_W, 3, C.jade);
    p.rect(0, HUD_H - 1, HUD_W, 1, C.line);
    for (const x of [172, 456, 556]) p.rect(x, 14, 1, 68, C.line);

    // Time
    const low = state.timeLeft <= 10;
    p.text('TIME', 16, 11, { scale: 2, color: C.dim });
    p.text(formatTime(state.timeLeft), 16, 30, { scale: 4, color: low ? C.coral : C.cream });
    p.rect(16, 78, 138, 6, 0x173143);
    const tf = Math.max(0, Math.min(1, state.timeLeft / RULES.timeLimit));
    const tcol = low ? C.coral : state.timeLeft < 25 ? C.amber : C.jade;
    p.rect(16, 78, Math.max(2, Math.round(138 * tf)), 6, tcol);

    // Beacons and next target
    p.text(`BEACONS ${state.count}/${BEACONS.length}`, 188, 11, { scale: 2, color: C.dim });
    for (let i = 0; i < BEACONS.length; i++) {
      const x = 188 + i * 25;
      if (state.collected[i]) {
        p.rect(x, 30, 20, 16, C.jade);
        p.rect(x + 6, 35, 8, 6, 0x0a3a35);
      } else if (i === target) {
        p.rect(x, 30, 20, 16, C.amber);
        p.rect(x + 7, 34, 6, 8, 0x4a2a05);
      } else {
        p.rect(x, 30, 20, 16, 0x19384b);
        p.rect(x + 7, 34, 6, 8, 0x0b1d29);
      }
    }
    if (target >= 0) {
      const b = BEACONS[target];
      const dist = Math.round(Math.hypot(b.x - state.x, b.y - state.y, b.z - state.z));
      const dir = directionWords(relativeBearing(state, b.x, b.z));
      p.text(`NEXT ${dist}M ${dir}`, 188, 58, { scale: 2, color: C.gold, maxWidth: 256 });
    } else {
      p.text('ALL BEACONS LIT', 188, 58, { scale: 2, color: C.jade });
    }

    // Hull
    p.text('HULL', 472, 11, { scale: 2, color: C.dim });
    const hullColor = state.hull >= 2 ? C.jade : state.hull === 1 ? C.coral : 0x55222a;
    for (let i = 0; i < RULES.hull; i++) {
      p.rect(472, 30 + i * 14, 64, 9, i < state.hull ? hullColor : 0x173143);
    }
    p.text(`HITS ${state.hits}`, 472, 78, { scale: 2, color: C.dim });

    // Boost
    p.text('BOOST', 572, 11, { scale: 2, color: C.dim });
    p.rect(572, 31, 88, 13, 0x173143);
    const bf = Math.max(0, Math.min(1, state.boost / 100));
    p.rect(572, 31, Math.max(2, Math.round(88 * bf)), 13, state.boosting ? C.amber : 0x62dff3);
    p.text(`${Math.round(state.boost)}%`, 572, 54, { scale: 2, color: state.boosting ? C.amber : C.cream });
    p.text('SPACE', 572, 79, { scale: 1, color: C.dim2, gap: 1 });
  }

  function drawModalShell(accent: number): void {
    const p = modalPanel;
    p.clear();
    p.rect(0, 0, 680, 470, C.bg);
    p.rect(0, 0, 680, 4, accent);
    p.rect(0, 466, 680, 4, accent);
    p.rect(10, 12, 660, 1, 0x1b3d51);
    p.rect(10, 457, 660, 1, 0x1b3d51);
    p.rect(10, 12, 48, 3, accent);
    p.rect(10, 12, 3, 48, accent);
    p.rect(622, 12, 48, 3, accent);
    p.rect(667, 12, 3, 48, accent);
    p.rect(10, 455, 48, 3, accent);
    p.rect(10, 410, 3, 48, accent);
    p.rect(622, 455, 48, 3, accent);
    p.rect(667, 410, 3, 48, accent);
  }

  function showTitle(): void {
    hideControls();
    hudPanel.clear();
    hideBanner();
    const p = modalPanel;
    drawModalShell(C.amber);
    p.text('TIDE3D ORIGINAL  /  HARBOR FLIGHT 07', 340, 24, {
      scale: 2,
      color: C.jade,
      align: 'center',
      maxWidth: 620,
    });
    p.text('南港夜航', 340, 46, { size: 58, color: C.amber, align: 'center', maxWidth: 600 });
    p.rect(250, 118, 180, 2, 0x8a5b22);
    p.text('SOUTH HARBOR NIGHT PATROL', 340, 128, {
      scale: 3,
      color: C.cream,
      align: 'center',
      maxWidth: 620,
      gap: 2,
    });
    p.text('驾驶夜鹭-07，九十秒内点亮八枚信标，避开吊机与货轮。', 340, 168, {
      size: 20,
      color: 0xa7d5de,
      align: 'center',
      maxWidth: 610,
    });
    p.text('FLY NIGHT HERON 07 / LIGHT 8 BEACONS IN 90S', 340, 202, {
      scale: 2,
      color: 0x70a8bd,
      align: 'center',
      maxWidth: 620,
    });
    p.rect(70, 228, 540, 1, 0x1b3d51);
    p.text('A / D 转向    W / S 升降    SPACE 推进', 340, 242, {
      size: 22,
      color: 0xeaf8fb,
      align: 'center',
      maxWidth: 600,
    });
    p.text('A / D TURN     W / S CLIMB     SPACE BOOST', 340, 276, {
      scale: 2,
      color: 0x7fb8c9,
      align: 'center',
      maxWidth: 620,
    });
    p.text('每枚信标补充推进能量，允许碰撞三次，R 键随时重开。', 340, 300, {
      size: 19,
      color: 0xffc879,
      align: 'center',
      maxWidth: 610,
    });
    p.text('BEACONS REFILL BOOST / 3 HITS MAX / R RESTARTS', 340, 328, {
      scale: 2,
      color: 0x8aaebe,
      align: 'center',
      maxWidth: 620,
    });
    p.button('start', 170, 360, 340, 58, {
      label: 'START NIGHT PATROL',
      size: 24,
      color: C.ink,
      background: C.amber,
    });
    p.text('SPACE / ENTER / TAP START', 340, 434, {
      scale: 2,
      color: 0x66a0b4,
      align: 'center',
      maxWidth: 600,
    });
  }

  function showResult(): void {
    hideControls();
    hudPanel.clear();
    hideBanner();
    const won = state.mode === 'won';
    const accent = won ? C.jade : C.coral;
    const p = modalPanel;
    drawModalShell(accent);
    p.text('PATROL REPORT  /  NIGHT HERON 07', 340, 24, {
      scale: 2,
      color: accent,
      align: 'center',
      maxWidth: 620,
    });
    p.text(won ? '夜航完成' : '夜航终止', 340, 46, {
      size: 58,
      color: accent,
      align: 'center',
      maxWidth: 600,
    });
    p.text(won ? `ALL BEACONS LIT / RANK ${rating(state)}` : 'MISSION FAILED', 340, 122, {
      scale: 3,
      color: C.cream,
      align: 'center',
      maxWidth: 620,
      gap: 2,
    });
    p.rect(250, 154, 180, 2, won ? 0x2b7f73 : 0x7d322d);
    let zh: string;
    let en: string;
    if (won) {
      zh = '八枚潮汐信标全部点亮，南港的灯火重新连成一线。';
      en = 'SOUTH HARBOR SHINES AGAIN';
    } else if (state.loseReason === 'hull') {
      zh = '夜鹭-07 船体受损，被迫返航。';
      en = 'HULL LOST - NIGHT HERON 07 RETURNS TO PORT';
    } else {
      zh = '限时耗尽，仍有信标留在黑暗里。';
      en = `TIME UP - ${state.count}/8 BEACONS LIT`;
    }
    p.text(zh, 340, 170, { size: 21, color: 0xb7dce4, align: 'center', maxWidth: 610 });
    p.text(en, 340, 204, { scale: 2, color: 0x80b0c0, align: 'center', maxWidth: 620 });

    const stats: [string, string, number][] = [
      ['TIME LEFT', `${formatTime(state.timeLeft)}S`, accent],
      ['BEACONS', `${state.count}/8`, C.amber],
      ['HITS / HULL', `${state.hits} / ${state.hull}`, state.hull > 0 ? C.jade : C.coral],
    ];
    for (let i = 0; i < stats.length; i++) {
      const x = 64 + i * 188;
      p.rect(x, 236, 172, 68, C.panel);
      p.rect(x, 236, 172, 2, stats[i][2]);
      p.text(stats[i][0], x + 12, 246, { scale: 2, color: 0x7fabbe });
      p.text(stats[i][1], x + 12, 266, { scale: 4, color: 0xfff1dc, maxWidth: 150 });
    }
    p.button('restart', 170, 328, 340, 60, {
      label: 'FLY AGAIN  R',
      size: 25,
      color: C.ink,
      background: won ? C.jade : C.amber,
    });
    p.text('按 R 键，或点击按钮，立即重新起飞。', 340, 402, {
      size: 19,
      color: 0x9bced9,
      align: 'center',
      maxWidth: 610,
    });
    p.text('PRESS R OR TAP THE BUTTON TO RESTART INSTANTLY', 340, 434, {
      scale: 2,
      color: 0x6ea2b5,
      align: 'center',
      maxWidth: 620,
    });
  }

  function updateHum(): void {
    if (state.mode !== 'flying') {
      if (humKey !== 'off') {
        game.audio.sustain([]);
        humKey = 'off';
      }
      return;
    }
    const key = `${Math.round(state.speed * 2)}:${state.boosting ? 1 : 0}:${Math.round(state.boost / 20)}`;
    if (key === humKey) return;
    humKey = key;
    const freq = 72 + (state.speed - RULES.baseSpeed) * 14;
    const clampFreq = (f: number): number => Math.min(16000, Math.max(20, Math.round(f)));
    game.audio.sustain([
      {
        wave: 'sawtooth',
        frequency: clampFreq(freq),
        volume: Math.min(1, Math.max(0, 0.026 + (state.boosting ? 0.022 : 0))),
        cutoff: 360 + (state.boosting ? 280 : 0),
      },
      { wave: 'sine', frequency: clampFreq(freq * 2.02), volume: 0.018, cutoff: 900 },
    ]);
  }

  function handleEvents(events: FlightEvent[]): void {
    for (const e of events) {
      if (e.type === 'collect') {
        harbor.collectBeacon(e.index);
        tmpVec.set(e.x, e.y, e.z);
        pickupFx.burst(tmpVec, 38);
        game.audio.play('patrol-collect', { volume: 0.16 + Math.min(0.08, e.count * 0.01) });
        showBanner(`BEACON ${e.count}/8 LIT  -  BOOST +18`, 'info', 1.5);
      } else if (e.type === 'hit') {
        tmpVec.set(e.x, e.y + 0.2, e.z);
        hitFx.burst(tmpVec, 40);
        game.audio.play('patrol-hit');
      } else if (e.type === 'warning') {
        if (e.text.startsWith('HIT!')) {
          showBanner(e.text, 'danger', 2.0);
          game.audio.play('patrol-warn', { volume: 0.12 });
        } else if (e.text.startsWith('BOOST')) {
          showBanner(e.text, 'warn', 1.25);
          game.audio.play('patrol-warn', { volume: 0.07 });
        } else if (e.text.startsWith('TEN')) {
          showBanner(e.text, 'warn', 2.5);
          game.audio.play('patrol-warn', { volume: 0.14 });
        } else {
          showBanner(e.text, 'warn', 1.8);
          game.audio.play('patrol-warn', { volume: 0.09 });
        }
      } else if (e.type === 'win') {
        tmpVec.set(state.x, state.y, state.z);
        pickupFx.burst(tmpVec, 70);
        game.audio.play('patrol-win');
        showResult();
      } else if (e.type === 'lose') {
        tmpVec.set(state.x, state.y, state.z);
        hitFx.burst(tmpVec, 26);
        game.audio.play('patrol-lose');
        showResult();
      }
    }
  }

  function beginRun(): void {
    startRun(state);
    state.elapsed = worldClock;
    boostVisual = 0;
    humKey = '';
    hudSig = '';
    camInit = false;
    bannerTimer = 0;
    bannerActive = false;
    pickupFx.clear();
    hitFx.clear();
    trailFx.clear();
    harbor.resetBeacons();
    harbor.aircraft.update(worldClock, 0, 0, 0, true);
    modalPanel.clear();
    renderControls();
    updateHum();
    game.audio.play('patrol-start');
  }

  // Input edges. R always restarts in one press; Space/Enter also starts or restarts.
  level.onInput('restart', () => beginRun());
  level.onInput('start', () => {
    if (state.mode !== 'flying') beginRun();
  });
  level.onInput('boost', () => {
    if (state.mode === 'title') beginRun();
  });

  function desiredCamera(pos: THREE.Vector3, look: THREE.Vector3): void {
    const sy = Math.sin(state.yaw);
    const cy = Math.cos(state.yaw);
    if (state.mode === 'title') {
      const a = 0.62 + Math.sin(worldClock * 0.22) * 0.3;
      const r = 9.6;
      pos.set(state.x + Math.sin(a) * r, 4.7, state.z + Math.cos(a) * r);
      look.set(state.x, state.y + 0.35, state.z - 2.0);
    } else if (state.mode === 'flying') {
      const d = 10.6 + boostVisual * 1.7;
      pos.set(state.x + sy * d, state.y + 4.45 + boostVisual * 0.35, state.z + cy * d);
      look.set(state.x - sy * 4.4, state.y + 1.15, state.z - cy * 4.4);
    } else {
      pos.set(state.x + sy * 12.2, state.y + 5.6, state.z + cy * 12.2);
      look.set(state.x, state.y + 0.6, state.z);
    }
  }

  function updateCamera(dt: number): void {
    desiredCamera(camTarget, lookTarget);
    if (!camInit) {
      camPos.copy(camTarget);
      camLook.copy(lookTarget);
      camInit = true;
    } else {
      const kPos = state.mode === 'flying' ? 5.2 : 2.6;
      const kLook = state.mode === 'flying' ? 7.0 : 3.2;
      camPos.lerp(camTarget, 1 - Math.exp(-dt * kPos));
      camLook.lerp(lookTarget, 1 - Math.exp(-dt * kLook));
    }
    const shake = state.mode === 'flying' ? state.shake : 0;
    const amp = shake * shake;
    camera.position.set(
      camPos.x + Math.sin(worldClock * 71) * 0.34 * amp,
      camPos.y + Math.cos(worldClock * 63) * 0.26 * amp,
      camPos.z + Math.sin(worldClock * 53) * 0.22 * amp,
    );
    camera.lookAt(camLook);
    const targetFov = state.mode === 'title' ? 52 : 58 + boostVisual * 6.5;
    fovCurrent += (targetFov - fovCurrent) * Math.min(1, dt * 3.5);
    if (Math.abs(camera.fov - fovCurrent) > 0.03) {
      camera.fov = fovCurrent;
      camera.updateProjectionMatrix();
    }
  }

  level.onTick(({ delta }) => {
    worldClock += delta;

    // The editor renderer runs the same world; ACES keeps the emissives crisp.
    if (!rendererReady && game.renderer) {
      const renderer = game.renderer;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.06;
      rendererReady = true;
    }

    const input: FlightInput = {
      turn: Number(game.input.held('left')) - Number(game.input.held('right')),
      climb: Number(game.input.held('up')) - Number(game.input.held('down')),
      boost: game.input.held('boost'),
    };

    if (state.mode === 'flying') {
      handleEvents(stepFlight(state, input, delta));
    }

    const target = state.mode === 'flying' ? targetBeacon(state) : -1;
    harbor.update(worldClock, target, state.mode === 'won');

    // Aircraft pose and visual response.
    const targetBoost = state.mode === 'flying' && state.boosting ? 1 : 0;
    boostVisual += (targetBoost - boostVisual) * Math.min(1, delta * 6.5);
    const craft = harbor.aircraft;
    craft.root.position.set(state.x, state.y, state.z);
    craft.root.rotation.y = state.yaw;
    const invulnerable = state.mode === 'flying' && state.hitCooldown > 0;
    const blink = !invulnerable || Math.floor(worldClock * 18) % 2 === 0;
    craft.update(worldClock, boostVisual, state.yawRate, state.climbVel, blink);

    // Exhaust wake and pooled particles.
    trailFx.position.set(
      state.x + Math.sin(state.yaw) * 1.35,
      state.y - 0.12,
      state.z + Math.cos(state.yaw) * 1.35,
    );
    trailFx.rate = state.mode === 'flying' && state.boosting ? 56 : 0;
    pickupFx.update(delta);
    hitFx.update(delta);
    trailFx.update(delta);

    updateHum();

    // Camera, sky and the camera-relative star layer.
    updateCamera(delta);
    harbor.skyGroup.position.set(camera.position.x, 0, camera.position.z);
    sky.update(camera);

    // Banner and HUD only redraw when something visible changes.
    if (bannerActive) {
      bannerTimer -= delta;
      if (bannerTimer <= 0) hideBanner();
    }
    if (state.mode === 'flying') {
      const sig = [
        Math.ceil(state.timeLeft * 10),
        state.count,
        state.hull,
        state.hits,
        target,
        Math.round(state.boost / 10),
        state.boosting ? 1 : 0,
        Math.round(state.x + state.z * 0.37),
        Math.round(state.y),
      ].join('|');
      if (sig !== hudSig) {
        hudSig = sig;
        renderHud(target);
      }
    }
  });

  level.inspect('night-patrol', () => ({
    mode: state.mode,
    count: state.count,
    hull: state.hull,
    hits: state.hits,
    timeLeft: Math.round(state.timeLeft * 10) / 10,
    x: Math.round(state.x * 100) / 100,
    y: Math.round(state.y * 100) / 100,
    z: Math.round(state.z * 100) / 100,
    yaw: Math.round(state.yaw * 1000) / 1000,
    boost: Math.round(state.boost),
    target: targetBeacon(state),
    loseReason: state.loseReason,
    collected: state.collected.slice(),
  }));

  level.onLeave(() => {
    game.audio.sustain([]);
    if (game.postProcess === bloom) game.postProcess = undefined;
  });

  // Initial title tableau, then the first tick starts the harbor clock.
  harbor.aircraft.root.position.set(state.x, state.y, state.z);
  harbor.aircraft.root.rotation.y = state.yaw;
  harbor.aircraft.update(0, 0, 0, 0, true);
  harbor.update(0, -1, false);
  showTitle();
  updateCamera(0);
  harbor.skyGroup.position.set(camera.position.x, 0, camera.position.z);
  sky.update(camera);
});

game.levels.go('harbor');
game.start();
