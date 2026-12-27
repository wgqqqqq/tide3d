// The host maps input to screen axes. Rust owns the camera and every simulation step.
const get = (id) => document.getElementById(id);
const verify = new URLSearchParams(location.search).has('verify');
const canvas = get('island'),
  status = get('status'),
  berth = get('berth');
const stick = get('stick'),
  knob = get('knob'),
  replay = get('replay'),
  help = get('instructions');
const keys = new Set(),
  pointers = new Map();
const directions = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
]);
const pad = { id: null, x: 0, z: 0 };
let game,
  scheduled = false,
  failed = false,
  frames = 0;
let width = 0,
  height = 0,
  last = 0,
  cameraDirty = true,
  playing = false,
  tick = 0,
  phase = 0;
let misses = 0;

function fail(error) {
  failed = true;
  canvas.dataset.ready = 'false';
  status.textContent = game
    ? '渲染已中断，请重新加载。'
    : '无法启动 WebGPU。请使用支持 WebGPU 的浏览器，通过本机地址或 HTTPS 打开。';
  get('retry').hidden = false;
  document.querySelector('main').classList.remove('ready');
  berth.hidden = true;
  console.error(error);
}
function schedule() {
  if (!game || scheduled || document.hidden || failed || help.open) return;
  scheduled = true;
  requestAnimationFrame(update);
}
function resize() {
  const ratio = Math.min(devicePixelRatio || 1, 2);
  width = Math.round(canvas.clientWidth * ratio);
  height = Math.round(canvas.clientHeight * ratio);
  cameraDirty = true;
  if (game) game.resize(width, height);
  schedule();
}
function axis(a, b) {
  return Number(keys.has(a) || keys.has(b));
}
function update(time) {
  scheduled = false;
  if (document.hidden || help.open || failed || !width || !height) return;
  const dt = last ? Math.min(Math.max((time - last) / 1000, 0), 0.1) : 0;
  last = time;
  try {
    const x = pad.x + axis('ArrowRight', 'KeyD') - axis('ArrowLeft', 'KeyA');
    const z = pad.z + axis('ArrowDown', 'KeyS') - axis('ArrowUp', 'KeyW');
    if (playing) {
      phase += dt * 60;
      while (phase >= 1 && playing) {
        phase--;
        if (game.replay_frame(tick++)) {
          setPlayback(false);
        }
      }
    } else {
      game.advance(dt, x, z);
    }
    if (!game.draw()) {
      if (++misses > 90) throw new Error('WebGPU surface unavailable');
      schedule();
      return;
    }
    misses = 0;
    const docked = game.docked();
    if (!canvas.dataset.ready) canvas.dataset.ready = 'true';
    // Keep matrix readback and serialization out of normal gameplay.
    if (verify) {
      canvas.dataset.frames = String(++frames);
      canvas.dataset.matrix = JSON.stringify(Array.from(game.boat_matrix()));
      canvas.dataset.docked = String(docked);
    }
    if (!playing && canvas.dataset.replay === 'playing') canvas.dataset.replay = 'done';
    if (docked) {
      berth.hidden = true;
    } else if (cameraDirty) {
      const [u, v] = game.pier_uv(canvas.width / canvas.height);
      berth.hidden = u < 0 || u > 1 || v < 0 || v > 1;
      berth.style.left = 100 * u + '%';
      berth.style.top = 100 * v + '%';
      cameraDirty = false;
    }
    const text = docked
      ? '已安全靠岸，按重置再次启航'
      : playing
        ? '正在回放示范航线'
        : '驾驶帆船，停靠在木栈桥旁';
    if (status.textContent !== text) status.textContent = text;
    if (playing || (!docked && (x || z))) schedule();
    else last = 0;
  } catch (error) {
    fail(error);
  }
}

function setPlayback(active) {
  playing = active;
  replay.setAttribute('aria-pressed', String(active));
  replay.querySelector('span').textContent = active ? '结束回放' : '航线回放';
}
function cancelPlayback() {
  if (playing) {
    setPlayback(false);
    canvas.dataset.replay = 'stopped';
    last = 0;
    schedule();
  }
}
function releasePad() {
  pad.id = null;
  pad.x = pad.z = 0;
  knob.style.transform = '';
  schedule();
}
function release() {
  keys.clear();
  pointers.clear();
  last = 0;
  releasePad();
}
function reset() {
  release();
  cameraDirty = true;
  setPlayback(false);
  canvas.dataset.replay = 'idle';
  game.reset();
  schedule();
}
get('reset').onclick = reset;
replay.onclick = () => {
  if (playing) {
    cancelPlayback();
    return;
  }
  reset();
  tick = phase = 0;
  setPlayback(true);
  canvas.dataset.replay = 'playing';
  schedule();
};
get('help').onclick = () => {
  help.showModal();
  release();
};
help.onclose = () => {
  last = 0;
  canvas.focus();
  schedule();
};
get('retry').onclick = () => location.reload();
const full = get('fullscreen');
full.hidden = !document.fullscreenEnabled;
full.onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    full.hidden = true;
  }
};
document.addEventListener('fullscreenchange', () => {
  full.title = document.fullscreenElement ? '退出全屏' : '进入全屏';
  full.setAttribute('aria-label', full.title);
  resize();
});

window.addEventListener('keydown', (e) => {
  if (!game || failed || help.open || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.code === 'KeyR') {
    if (!e.repeat) reset();
    return;
  }
  if (!directions.has(e.code)) return;
  e.preventDefault();
  if (!keys.has(e.code)) {
    cancelPlayback();
    keys.add(e.code);
    schedule();
  }
});
window.addEventListener('keyup', (e) => {
  if (keys.delete(e.code)) schedule();
});
window.addEventListener('blur', release);
document.addEventListener('visibilitychange', () => {
  release();
  if (!document.hidden) resize();
});

function steer(e) {
  if (e.pointerId !== pad.id) return;
  const r = stick.getBoundingClientRect();
  const dx = e.clientX - r.left - r.width / 2,
    dy = e.clientY - r.top - r.height / 2;
  const radius = r.width * 0.3,
    scale = Math.max(radius, Math.hypot(dx, dy));
  pad.x = dx / scale;
  pad.z = dy / scale;
  if (Math.hypot(pad.x, pad.z) < 0.1) pad.x = pad.z = 0;
  knob.style.transform = 'translate(' + pad.x * radius + 'px,' + pad.z * radius + 'px)';
  schedule();
}
stick.onpointerdown = (e) => {
  if (!game || e.button !== 0 || pad.id !== null) return;
  cancelPlayback();
  pad.id = e.pointerId;
  stick.setPointerCapture(e.pointerId);
  steer(e);
};
stick.onpointermove = steer;
stick.onlostpointercapture =
  stick.onpointercancel =
  stick.onpointerup =
    (e) => {
      if (e.pointerId === pad.id) releasePad();
    };

function zoomBy(factor) {
  cameraDirty = true;
  game.zoom_by(factor);
  schedule();
}
function gap() {
  const [a, b] = pointers.values();
  return Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
}
canvas.onpointerdown = (e) => {
  if (!game || e.button !== 0 || pointers.size >= 2) return;
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
};
canvas.onpointermove = (e) => {
  const point = pointers.get(e.pointerId);
  if (!point) return;
  const dx = e.clientX - point.x;
  const previous = pointers.size === 2 ? gap() : 0;
  point.x = e.clientX;
  point.y = e.clientY;
  if (previous) {
    zoomBy(gap() / previous);
    return;
  }
  if (!dx) return;
  cancelPlayback();
  cameraDirty = true;
  game.orbit(-dx * 0.005);
  schedule();
};
canvas.onlostpointercapture =
  canvas.onpointerup =
  canvas.onpointercancel =
    (e) => pointers.delete(e.pointerId);
canvas.addEventListener(
  'wheel',
  (e) => {
    if (!game) return;
    e.preventDefault();
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
    zoomBy(Math.exp(Math.min(1, Math.max(-1, -delta * 0.0015))));
  },
  { passive: false },
);

async function start() {
  if (!isSecureContext || !navigator.gpu)
    throw new Error('A secure context and WebGPU are required');
  const { default: init, createIsland } = await import('./tide3d.js');
  await init();
  resize();
  canvas.width = width;
  canvas.height = height;
  game = await createIsland(canvas);
  canvas.dataset.adapter = game.adapter();
  new ResizeObserver(resize).observe(canvas);
  window.addEventListener('resize', resize);
  document.querySelector('main').classList.add('ready');
  resize();
}
start().catch(fail);
