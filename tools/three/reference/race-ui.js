// A race presentation on the same scene and camera in QuickJS and WebGPU.
// No browser font, DOM, canvas or platform event listeners are required.
import { GamePanel } from '../../../packages/engine/ui.js';

const W = 1280,
  H = 800;
const ink = 0x0c1422,
  slate = 0x1d2a3d,
  rule = 0x384960;
const ice = 0xeef6ff,
  grey = 0xb3c5d9,
  lime = 0xccfa46,
  orange = 0xff8859;
const clamp = (v, max = 1) => Math.min(max, Math.max(0, Number(v) || 0));
const pad = (n, length = 2) => String(n).padStart(length, '0');
function clock(seconds) {
  const t = Math.round(clamp(seconds, 59999) * 1000);
  return pad(Math.floor(t / 60000)) + ':' + pad(Math.floor(t / 1000) % 60) + '.' + pad(t % 1000, 3);
}
function name(value, fallback) {
  return String(value || fallback)
    .toUpperCase()
    .replace(/[ÉÈÊ]/g, 'E')
    .replace(/-/g, ' ')
    .slice(0, 21);
}

function text(p, str, x, y, scale = 2, color = ice, italic = false) {
  p.text(str, x, y, { scale, color, italic });
}

function stripes(p, x, y, color) {
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 6; j++) p.rect(x + i * 13 + 10 - 2 * j, y + 4 * j, 8, 4, color);
}

function checker(p, x, y) {
  for (let i = 0; i < 6; i++)
    for (let j = 0; j < 3; j++) if ((i + j) % 2 === 0) p.rect(x + i * 10, y + j * 10, 10, 10, ice);
}

function button(p, action, label, x, y, w, h, primary = false) {
  p.rect(x, y, w, h, primary ? lime : slate).button(action, x, y, w, h);
  const scale = primary ? 4 : 3;
  text(
    p,
    label,
    x + (w - (6 * label.length - 1) * scale) / 2,
    y + (h - 7 * scale) / 2,
    scale,
    primary ? ink : ice,
    primary,
  );
}

function card(p, m) {
  const { phase, time, best, penalty } = m;
  const menu = phase === 'menu',
    paused = phase === 'paused',
    finished = phase === 'finished';
  const loading = phase === 'loading',
    failed = phase === 'error';
  const accent = failed ? orange : lime;
  p.rect(0, 0, 448, 624, ink).rect(0, 0, 448, 8, accent);
  stripes(p, 28, 38, accent);
  text(p, 'TIDE3D / TIME ATTACK', 88, 44, 2, grey);
  if (finished) checker(p, 360, 36);
  const heading = paused ? 'PAUSED' : finished ? 'FINISH' : failed ? 'ERROR' : 'HILLCLIMB';
  text(p, heading, 28, 96, heading.length > 7 ? 7 : 8, ice, true);
  p.rect(28, 178, 392, 2, rule);
  if (paused || finished) {
    text(p, paused ? 'CURRENT TIME' : 'STAGE TIME', 28, 208, 2, grey);
    text(p, clock(time), 28, 244, 6, lime);
    text(p, 'BEST', 28, 314, 2, grey);
    text(p, best > 0 ? clock(best) : '--:--.---', 188, 314);
    text(p, 'PENALTIES', 28, 346, 2, grey);
    text(p, '+' + clamp(penalty, 9999).toFixed(1) + ' S', 188, 346, 2, penalty > 0 ? orange : ice);
  } else {
    text(p, 'STAGE', 28, 204, 2, accent);
    text(p, name(m.stage, 'STAGE 01'), 28, 234, 3);
    text(p, 'CAR', 28, 282, 2, accent);
    text(p, name(m.car, 'RACE CAR'), 28, 312, 3);
    if (menu) text(p, 'BEST   ' + (best > 0 ? clock(best) : '--:--.---'), 28, 358, 2, grey);
  }
  if (loading || failed) {
    const n = Math.floor(clamp(m.progress) * 100);
    text(p, failed ? 'LOAD FAILED' : 'LOADING', 28, 408, 3, accent);
    if (!failed) text(p, String(n).padStart(3, ' ') + '%', 350, 408, 3);
    p.rect(28, 450, 392, 10, rule).rect(28, 450, n * 3.92, 10, accent);
    const message = String(m.message || (failed ? 'RELOAD TO RETRY' : 'PREPARING STAGE'));
    text(p, message.slice(0, 32), 28, 492, 2, grey);
    text(p, message.slice(32, 64), 28, 518, 2, grey);
  } else {
    const primary = menu ? 'start' : paused ? 'resume' : 'restart';
    button(
      p,
      primary,
      menu ? 'START RUN' : paused ? 'RESUME' : 'RACE AGAIN',
      28,
      392,
      392,
      72,
      true,
    );
    if (menu) {
      text(p, 'ENTER', 28, 498, 2, lime);
      text(p, 'START', 128, 498);
      text(p, 'ARROWS', 28, 534, 2, lime);
      text(p, 'DRIVE', 128, 534);
      text(p, 'SPACE', 28, 570, 2, lime);
      text(p, 'HANDBRAKE', 128, 570);
      text(p, 'P', 268, 498, 2, lime);
      text(p, 'PAUSE', 306, 498);
      text(p, 'R', 268, 534, 2, lime);
      text(p, 'RESTART', 306, 534);
      text(p, 'M', 268, 570, 2, lime);
      text(p, 'SOUND', 306, 570);
    } else {
      if (paused) button(p, 'restart', 'RESTART', 28, 480, 190, 60);
      button(p, 'menu', 'MENU', paused ? 230 : 28, 480, paused ? 190 : 392, 60);
      text(p, paused ? 'ENTER  RESUME     R  RESTART' : 'ENTER  RACE AGAIN', 28, 572, 2, grey);
    }
  }
}

function controls(p, m, active) {
  // Keep the icon and its shortcut inside one target.
  p.rect(0, 0, 80, 72, ink).button('mute', 0, 0, 80, 72);
  const tint = m.muted ? orange : m.audioReady ? lime : ice;
  p.rect(12, 29, 10, 14, tint);
  for (let i = 0; i < 4; i++) p.rect(20 + i * 3, 28 - i * 3, 3, 16 + i * 6, tint);
  if (m.muted) {
    for (let i = 0; i < 5; i++)
      p.rect(36 + i * 3, 28 + i * 3, 4, 4, tint).rect(36 + i * 3, 40 - i * 3, 4, 4, tint);
  } else {
    p.rect(38, 28, 4, 16, tint).rect(46, 22, 4, 28, tint);
  }
  text(p, 'M', 60, 29, 2, grey);
  if (active) {
    p.rect(90, 0, 80, 72, ink).button('pause', 90, 0, 80, 72);
    p.rect(106, 20, 10, 32, ice).rect(124, 20, 10, 32, ice);
    text(p, 'P', 146, 29, 2, grey);
  }
}

function timer(p, time, penalty) {
  p.rect(0, 0, 330, 102, ink).rect(0, 0, 6, 102, lime);
  text(p, 'TIME', 24, 18, 2, grey);
  if (penalty > 0) text(p, '+' + penalty.toFixed(1) + ' S', 142, 18, 2, orange);
  text(p, time, 22, 48, 5, ice, true);
}

function track(p, progress, splits, total) {
  p.rect(0, 0, 462, 72, ink);
  text(p, 'STAGE', 20, 16, 2, grey);
  text(p, Math.floor(progress * 100) + '%', 96, 16, 2, lime);
  if (total) text(p, 'SPLIT ' + pad(splits) + '/' + pad(total), 304, 16, 2, grey);
  p.rect(20, 46, 422, 8, rule).rect(20, 46, Math.round(422 * progress), 8, lime);
}

function dash(p, speed, gear, rpm) {
  p.rect(0, 0, 318, 142, ink);
  p.rect(16, 18, 74, 76, lime);
  text(p, gear < 0 ? 'R' : gear === 0 ? 'N' : String(gear), 34, 28, 8, ink, true);
  text(p, pad(speed, 3), 98, 28, 8, ice, true);
  text(p, 'KM/H', 254, 64, 2, grey);
  for (let i = 0; i < 18; i++)
    p.rect(16 + 16 * i, 110, 12, 16, i >= rpm ? rule : i >= 15 ? orange : lime);
}

// Project the original track samples, retaining distance rather than sample index.
// The loading map and the compact driving map share orientation and endpoints.
function routeMap(route, width, height, margin) {
  let left = Infinity,
    right = -Infinity,
    near = Infinity,
    far = -Infinity;
  for (const { x, z } of route) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    near = Math.min(near, z);
    far = Math.max(far, z);
  }
  const scale = Math.min(
    (width - 2 * margin) / Math.max(1, right - left),
    (height - 2 * margin) / Math.max(1, far - near),
  );
  const points = [];
  for (const sample of route) {
    const x = Math.round((width + (2 * sample.x - left - right) * scale) / 2);
    const y = Math.round((height + (near + far - 2 * sample.z) * scale) / 2);
    const last = points[points.length - 1];
    if (last?.x !== x || last?.y !== y) points.push({ x, y, s: sample.s });
  }
  return points;
}

function plot(p, points, marker) {
  const first = points[0],
    last = points[points.length - 1];
  const overview = marker == null;
  if (overview) {
    for (let i = 0; i < p.width; i += 40) p.rect(i, 0, 1, p.height, rule);
    for (let j = 0; j < p.height; j += 40) p.rect(0, j, p.width, 1, rule);
    text(p, 'COURSE', 28, 28, 2, grey);
    text(p, (last.s / 1000).toFixed(2) + ' KM', 28, 62, 3, lime);
    for (const { x, y } of points) p.rect(x - 9, y - 9, 18, 18, ink);
  } else p.rect(0, 0, p.width, p.height, ink);
  const r = overview ? 4 : 2;
  for (const { x, y, s } of points)
    p.rect(x - r, y - r, 2 * r, 2 * r, overview || s <= marker ? lime : grey);
  if (overview) {
    for (const [pos, label] of [
      [first, 'START'],
      [last, 'FINISH'],
    ]) {
      p.rect(pos.x - 16, pos.y - 16, 32, 32, ink).rect(pos.x - 9, pos.y - 9, 18, 18, ice);
      text(p, label, pos.x + 34, pos.y - 7);
    }
  } else {
    const pos = points.find((v) => v.s >= marker) ?? last;
    p.rect(last.x - 5, last.y - 5, 10, 10, ice);
    p.rect(pos.x - 9, pos.y - 9, 18, 18, ink).rect(pos.x - 6, pos.y - 6, 12, 12, orange);
  }
}

export function createRaceUI() {
  let course, overview, mini;
  const panels = new Map();
  let visible = [];
  // Retain textures and invalidate only changed instruments.
  function show(key, x, y, width, height, value, paint) {
    if (!panels.has(key)) {
      panels.set(key, {
        panel: new GamePanel(width, height),
        x,
        y,
        bounds: { x: x / W, y: y / H, width: width / W, height: height / H },
      });
    }
    const item = panels.get(key);
    if (item.value !== value) {
      paint(item.panel.clear());
      item.value = value;
    }
    visible.push(item);
  }
  return {
    update(m) {
      visible = [];
      if (course !== m.route && m.route?.length > 1) {
        course = m.route;
        overview = routeMap(course, 680, 560, 50);
        mini = routeMap(course, 176, 202, 20);
        panels.get('mini')?.panel.dispose();
        panels.delete('mini');
      }
      const active = m.phase === 'racing' || m.phase === 'countdown';
      show('controls', 1082, 28, 170, 72, [active, m.audioReady, m.muted].join(), (p) =>
        controls(p, m, active),
      );
      if (!active) {
        const stamp = [
          m.phase,
          m.stage,
          m.car,
          m.time,
          m.best,
          m.penalty,
          Math.floor(clamp(m.progress) * 100),
          m.message,
        ].join('|');
        show('card', 32, 84, 448, 624, stamp, (p) => card(p, m));
        if (course && (m.phase === 'loading' || m.phase === 'error'))
          show('map', 544, 134, 680, 560, course, (p) => plot(p, overview));
        return;
      }
      const time = clock(m.time);
      const penalty = clamp(m.penalty, 9999);
      show('timer', 28, 28, 330, 102, [time, penalty].join(), (p) => timer(p, time, penalty));
      const fraction = clamp(m.progress);
      show(
        'track',
        409,
        28,
        462,
        72,
        [Math.round(fraction * 422), Math.floor(fraction * 100), m.splits, m.totalSplits].join(),
        (p) => track(p, fraction, m.splits, m.totalSplits),
      );
      const speed = Math.round(clamp(m.speed, 999));
      const gear = m.gear ?? 0;
      const rpm = Math.round(clamp(m.rpm / 8000) * 18);
      show('dash', 934, 630, 318, 142, [speed, gear, rpm].join(), (p) => dash(p, speed, gear, rpm));
      if (course) {
        const marker = Math.round((course[course.length - 1].s * fraction) / 5) * 5;
        show('mini', 28, 570, 176, 202, marker, (p) => plot(p, mini, marker));
      }
      if (m.phase === 'countdown') {
        const value = Math.ceil(clamp(m.countdown, 9));
        show('count', 564, 166, 152, 132, value, (p) => {
          p.rect(0, 0, 152, 132, lime);
          if (value) text(p, String(value), 34, 20, 13, ink, true);
          else text(p, 'GO', 14, 31, 10, ink, true);
        });
      }
    },
    attach(scene, camera) {
      const cleanup = [];
      const detach = () => {
        for (const remove of cleanup) remove();
      };
      try {
        for (const { panel, bounds } of visible) cleanup.push(panel.overlay(scene, camera, bounds));
      } catch (error) {
        detach();
        throw error;
      }
      return detach;
    },
    hit(x, y) {
      for (const item of visible) {
        const action = item.panel.hit(x * W - item.x, y * H - item.y);
        if (action) return action;
      }
      return null;
    },
    dispose() {
      for (const { panel } of panels.values()) panel.dispose();
      panels.clear();
      course = overview = mini = undefined;
      visible = [];
    },
  };
}
