import { TideRenderer } from '@tide3d/three';
import init from 'lumen-backend';
import { createReel } from './reel.js';

// The exhibition's WASM, optional stills and soundtrack are supplied by build.mjs.
const byId = (id) => document.getElementById(id);
const canvas = byId('view'),
  hud = byId('hud'),
  play = byId('play'),
  poster = byId('poster');
const chapters = [
  ['Umbra', '日冕之海', '#ffaf60'],
  ['Slipstream', '霓虹跃迁', '#72f7fc'],
  ['Nacre', '虹彩之结', '#ff9cc9'],
];
const duration = 8;
const total = duration * chapters.length;
let current = -1,
  position = 0,
  prev = 0;
let draw,
  renderer,
  dirty = true;
let playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
let pointer,
  x = 0,
  y = 0;
const track = exhibition.audio ? new Audio(exhibition.audio) : null;
let audible = false;
const buttons = chapters.map(([en, cn], i) => {
  const b = document.createElement('button');
  b.className = 'chapter';
  b.title = cn + ' · ' + (i + 1);
  b.ariaLabel = cn;
  const frame = document.createElement('b');
  if (exhibition.stills[i]) {
    const image = document.createElement('img');
    image.alt = '';
    image.src = exhibition.stills[i];
    frame.append(image);
  } else frame.textContent = '0' + (i + 1);
  b.append(frame);
  b.onclick = () => choose(i);
  document.querySelector('nav').append(b);
  return b;
});
function show(index) {
  current = index;
  x = y = 0;
  dirty = true;
  const [en, cn, color] = chapters[index];
  byId('part').textContent = '0' + (index + 1);
  byId('name').textContent = en;
  byId('cn').textContent = cn;
  document.documentElement.style.setProperty('--signal', color);
  for (const [i, b] of buttons.entries()) {
    b.setAttribute('aria-current', String(i === index));
    b.style.setProperty('--elapsed', 0);
  }
  if (!draw && exhibition.stills.length) poster.src = exhibition.stills[index];
}
function choose(index) {
  index = (index + chapters.length) % chapters.length;
  position = duration * index;
  show(index);
  if (audible) track.currentTime = position;
  prev = performance.now();
}
function controls() {
  play.setAttribute('aria-pressed', playing);
  play.ariaLabel = playing ? '暂停' : '播放';
  byId('sound').setAttribute('aria-pressed', audible);
  if (track) {
    if (!audible || !playing || document.hidden) track.pause();
    else {
      track.currentTime = position;
      track.play().catch((err) => {
        if (err.name !== 'AbortError') {
          audible = false;
          byId('sound').setAttribute('aria-pressed', false);
        }
      });
    }
  }
  prev = performance.now();
}
play.onclick = () => {
  playing = !playing;
  controls();
};
if (track) {
  track.loop = true;
  track.volume = 0.7;
  byId('sound').hidden = false;
  byId('sound').onclick = () => {
    audible = !audible;
    controls();
  };
}
document.addEventListener('visibilitychange', controls);
function toggle() {
  if (!draw) return;
  hud.inert = hud.classList.toggle('off');
}
byId('hide').onclick = toggle;
byId('full').hidden = !document.fullscreenEnabled;
byId('full').onclick = async () => {
  if (document.fullscreenElement) await document.exitFullscreen();
  else if (document.fullscreenEnabled) await document.documentElement.requestFullscreen();
};
document.onfullscreenchange = () =>
  byId('full').setAttribute('aria-pressed', !!document.fullscreenElement);
window.addEventListener('keydown', (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
  switch (e.code) {
    case 'ArrowLeft':
      choose(current - 1);
      break;
    case 'ArrowRight':
      choose(current + 1);
      break;
    case 'Digit1':
    case 'Digit2':
    case 'Digit3':
      choose(Number(e.code.slice(-1)) - 1);
      break;
    case 'Space':
      play.click();
      break;
    case 'KeyM':
      byId('sound').click();
      break;
    case 'KeyF':
      byId('full').click();
      break;
    case 'KeyH':
      toggle();
      break;
    case 'Escape':
      if (hud.inert) toggle();
      break;
    default:
      return;
  }
  e.preventDefault();
});
canvas.onpointerdown = (e) => {
  if (!e.isPrimary || e.button !== 0) return;
  canvas.setPointerCapture(e.pointerId);
  pointer = { sx: e.clientX, sy: e.clientY, x, y, moved: false };
};
canvas.onpointermove = (e) => {
  if (!e.isPrimary || !pointer) return;
  const dx = e.clientX - pointer.sx,
    dy = e.clientY - pointer.sy;
  if (!pointer.moved && Math.hypot(dx, dy) < 3) return;
  pointer.moved = true;
  if (!draw) return;
  const clamp = (n) => Math.min(1, Math.max(-1, n));
  x = clamp(pointer.x + (dx * 2.3) / innerWidth);
  y = clamp(pointer.y - (dy * 2.3) / innerHeight);
  dirty = true;
};
canvas.onpointerup = (e) => {
  if (!e.isPrimary) return;
  if (pointer && !pointer.moved) toggle();
  pointer = null;
};
canvas.onlostpointercapture = () => {
  pointer = null;
};
function resize() {
  const ratio = Math.min(
    devicePixelRatio,
    1920 / innerWidth,
    1440 / innerHeight,
    Math.sqrt(2073600 / innerWidth / innerHeight),
  );
  renderer.setSize(
    Math.max(1, Math.round(innerWidth * ratio)),
    Math.max(1, Math.round(innerHeight * ratio)),
    false,
  );
  dirty = true;
}
function frame(now) {
  if (!document.hidden && playing) {
    const delta = Math.max(0, now - prev) * 0.001;
    position = (audible && !track.paused ? track.currentTime : position + delta) % total;
  }
  prev = now;
  const index = Math.floor(position / duration);
  if (current !== index) show(index);
  const t = position % duration;
  if (dirty || playing) {
    draw?.(current, t, x, y);
    buttons[current].style.setProperty('--elapsed', t / duration);
    dirty = false;
  }
  requestAnimationFrame(frame);
}
async function run() {
  if (exhibition.stills.length) {
    poster.src = exhibition.stills[0];
    poster.hidden = false;
  }
  try {
    if (!navigator.gpu) throw Error('WebGPU unavailable');
    const bytes = Uint8Array.from(atob(runtime), (c) => c.charCodeAt(0));
    await init({ module_or_path: bytes });
    renderer = new TideRenderer({ canvas });
    resize();
    await renderer.ready;
    draw = createReel(renderer);
    show(0);
    draw(0, 0);
    window.addEventListener('resize', resize);
    poster.hidden = true;
  } catch (error) {
    console.error(error);
    const message = '当前浏览器未能启动 WebGPU，请用支持 WebGPU 的 Chrome 打开';
    if (!exhibition.stills.length) {
      byId('wait').textContent = message;
      return;
    }
    draw = null;
    canvas.hidden = true;
    byId('hide').hidden = true;
    document.querySelector('.hint').textContent = '静帧预览 · 请使用支持 WebGPU 的浏览器';
    show(0);
  }
  byId('wait').hidden = true;
  hud.hidden = false;
  controls();
  requestAnimationFrame(frame);
}
run();
