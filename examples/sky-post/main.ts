// Press Space or click the drop button when the guide turns green.
import * as THREE from '@tide3d/three';
import { Goals, Game, audio, ui, GamePanel, GameSession } from '@tide3d/engine';
import { harbor } from './harbor';

const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(-10, 10, 6.25, -6.25, 0.1, 80);
camera.position.set(0, 9, 23);
camera.lookAt(0, 0, 0);
const goals = new Goals();
const game = new Game({ systems: [audio, ui], progress: goals, scene, camera, saveKey: 'sky-post.v2' });
const stops = [-5.7, 0, 5.7];
goals.add('deliveries', { target: stops.length });
function resetDeliveries() {
  game.load({ version: 2, progress: { deliveries: 0 }, data: null });
}

const { plane, prop, parcel, guide, arrow, light } = harbor(scene, stops);
function setMotor(running: boolean) {
  game.audio.sustain(
    running
      ? [
          { wave: 'noise', frequency: 240, volume: 0.16 },
          { wave: 'sawtooth', frequency: 52, volume: 0.023, cutoff: 200 },
        ]
      : [],
  );
}
plane.name = 'mail-plane';
parcel.name = 'parcel';
arrow.name = 'next-stop';
const session = new GameSession({ onChange: (phase) => setMotor(phase === 'playing') });
const header = new GamePanel(420, 94);
const controls = new GamePanel(330, 72);
const card = new GamePanel(800, 112);
game.ui.mount(header, { x: 0.025, y: 0.04, width: 0.31, height: 0.112 });
game.ui.mount(controls, { x: 0.73, y: 0.04, width: 0.245, height: 0.086 });
game.ui.mount(card, { x: 0.2, y: 0.83, width: 0.6, height: 0.134 });
const navy = 0x102646,
  gold = 0xffc952;
let shots = 0,
  x = -8,
  dir = 1,
  elapsed = 0,
  drop = 0,
  aim = 0,
  tip = '';
let best = 0;
try {
  const saved = game.load<{ shots: number }>();
  if (saved && Number.isInteger(saved.shots) && saved.shots >= stops.length) best = saved.shots;
} catch {
  // Invalid or inaccessible saves never block a new flight.
}
resetDeliveries();
let last = '';
function hud(score: number, ready: boolean) {
  const { phase, playing } = session;
  const key = [phase, score, shots, tip, ready, !!drop, game.audio.muted].join('/');
  if (last === key) return;
  last = key;
  const paused = phase === 'paused',
    done = phase === 'finished';
  header
    .clear()
    .rect(0, 0, 420, 94, navy)
    .rect(0, 0, 9, 94, gold)
    .text('云港空邮', 28, 13, { size: 34 })
    .text('SKY POST', 28, 62, { scale: 2, color: gold })
    .text(score + ' / ' + stops.length, 388, 32, { scale: 4, align: 'right' });
  controls
    .clear()
    .button('mute', 0, 0, 156, 72, {
      label: game.audio.muted ? '开音 M' : '静音 M',
      size: 25,
      background: navy,
    })
    .button('pause', 168, 0, 162, 72, {
      label: paused ? '继续 P' : playing ? '暂停 P' : '重开 R',
      size: 25,
      background: navy,
    });
  const title = done
    ? '三站送达！'
    : paused
      ? '航班暂停'
      : !playing
        ? '给三座浮岛送快递'
        : drop
          ? '包裹降落中'
          : ready
            ? '对准了！现在投递'
            : tip || '瞄准金色平台';
  const detail = done
    ? '本轮 ' + shots + ' 次投递    最佳 ' + best + ' 次'
    : playing
      ? '第 ' + (score + 1) + ' 站    已投递 ' + shots + ' 次'
      : '虚线变绿时按空格投递';
  card
    .clear()
    .rect(0, 0, 800, 112, navy)
    .rect(0, 0, 9, 112, gold)
    .text(title, 34, 15, { size: 35 })
    .text(detail, 34, 65, { size: 24, color: 0xc3dcf4 })
    .button('act', 503, 16, 280, 80, {
      label: (paused ? '继续' : done ? '再来' : playing ? '投递' : '起飞') + '   SPACE',
      size: 28,
      color: navy,
      background: ready ? 0x75e7ac : gold,
    });
}
function restart() {
  x = -8;
  dir = 1;
  elapsed = drop = shots = 0;
  resetDeliveries();
  tip = '';
  if (!session.restart()) session.start();
}
function action(id: string | null) {
  if (id === 'mute') {
    game.audio.muted = !game.audio.muted;
    if (!game.audio.muted && session.playing) setMotor(true);
  }
  if (id === 'pause') {
    if (session.playing) session.pause();
    else if (!session.resume()) restart();
  }
  if (id !== 'act') return;
  if (!session.playing) {
    if (!session.resume()) restart();
    return;
  }
  if (drop) return;
  shots++;
  drop = 1;
  aim = x;
  game.audio.play('switch');
}
game.input.on('jump', () => action('act'));
game.input.on('restart', restart);
globalThis.addEventListener?.('keydown', (e) => {
  if (e.repeat) return;
  if (e.code === 'KeyM') action('mute');
  if (e.code === 'KeyP') action('pause');
  if (e.code === 'Enter') action('act');
});
globalThis.addEventListener?.('pointerdown', (e) => {
  const { left, top, width, height } = game.renderer!.domElement.getBoundingClientRect();
  if (e.button === 0) action(game.ui.hit((e.clientX - left) / width, (e.clientY - top) / height));
});
session.ready();
// Keep the menu visible on the first frame, even with zero simulation ticks.
function pose() {
  const score = goals.get('deliveries');
  plane.position.set(x, 3.22 + 0.13 * Math.sin(elapsed * 3), 0.72);
  plane.rotation.y = dir === 1 ? -0.23 : Math.PI + 0.23;
  plane.rotation.z = 0.08 * Math.cos(elapsed * 3);
  parcel.visible = !!drop;
  parcel.position.set(aim, drop * 4.36 - 1.71, 0.72);
  arrow.visible = score < stops.length;
  arrow.position.x = stops[score] ?? 0;
  arrow.position.y = -0.82 + 0.15 * Math.cos(elapsed * 6);
  guide.visible = session.playing && !drop;
  guide.position.set(x, 0, 1.1);
  const ready = guide.visible && Math.abs(x - stops[score]) < 0.88;
  light(score, ready);
  hud(score, ready);
}
pose();
game.onTick(({ delta }) => {
  if (session.playing) {
    elapsed += delta;
    x += dir * 3.45 * delta;
    if (Math.abs(x) >= 8.35) dir *= -1;
    prop.rotation.x += delta * 35;
    if (drop) {
      drop = Math.max(0, drop - delta);
      if (!drop) {
        if (Math.abs(aim - stops[goals.get('deliveries')]) < 0.88) {
          const score = goals.advance('deliveries');
          tip = '';
          game.audio.play(score === stops.length ? 'win' : 'pickup');
          if (score === stops.length) {
            session.finish();
            if (!best || shots < best) {
              best = shots;
              try {
                game.save({ shots });
              } catch {
                /* Best score remains in memory. */
              }
            }
          }
        } else {
          tip = '错过了，等返航再试';
          game.audio.play('hit');
        }
      }
    }
  }
  pose();
});
game.start();
