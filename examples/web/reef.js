const get = (id) => document.getElementById(id);
const canvas = get('reef'),
  bar = get('position'),
  button = get('play'),
  progress = get('progress');
let host,
  seconds = 0,
  playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
let last,
  scheduled = false,
  yaw = -0.32,
  pitch = 0.12,
  zoom = 1,
  speed = 1,
  retries = 0,
  failed = false;
const pointers = new Map();
function stop(error) {
  failed = true;
  console.error(error);
  progress.textContent = host
    ? '渲染中断，请刷新页面重试。'
    : '加载失败，请用支持 WebGPU 的浏览器通过本机地址或 HTTPS 打开。';
  progress.hidden = false;
  document.querySelector('section').hidden = true;
}
function request() {
  if (host && !failed && !scheduled && !document.hidden) {
    scheduled = true;
    requestAnimationFrame(draw);
  }
}
function draw(time) {
  scheduled = false;
  if (document.hidden || failed || !canvas.clientWidth || !canvas.clientHeight) return;
  if (playing && last !== undefined)
    seconds = (seconds + Math.min(0.1, (time - last) / 1000) * speed) % host.duration();
  last = time;
  try {
    if (!host.draw(seconds, yaw, pitch, zoom)) {
      if (++retries > 90) throw Error('Surface unavailable');
      request();
      return;
    }
    retries = 0;
    if (!progress.hidden) {
      progress.hidden = true;
      document.querySelector('section').hidden = false;
    }
    get('timer').textContent = seconds.toFixed(2);
    bar.value = seconds;
    if (playing) request();
  } catch (e) {
    stop(e);
  }
}
function play(state) {
  playing = state;
  last = undefined;
  get('glyph').setAttribute('d', playing ? 'M8 6v12 M16 6v12' : 'M7 5l11 7-11 7Z');
  button.setAttribute('aria-label', playing ? '暂停' : '播放');
  request();
}
button.onclick = () => play(!playing);
bar.oninput = () => {
  seconds = Number(bar.value);
  play(false);
};
get('speed').onclick = () => {
  speed = speed === 2 ? 0.5 : speed * 2;
  get('speed').textContent = speed + '×';
};
function home() {
  yaw = -0.32;
  pitch = 0.12;
  zoom = 1;
  request();
}
get('home').onclick = home;
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || !host || e.repeat) return;
  if (e.code === 'Space' && !e.target.closest('button,a')) {
    e.preventDefault();
    play(!playing);
  }
  if (e.code === 'KeyR') home();
});
function resize() {
  if (!host) return;
  const dpr = Math.min(devicePixelRatio, 2);
  host.resize(Math.round(canvas.clientWidth * dpr), Math.round(canvas.clientHeight * dpr));
  request();
}
document.addEventListener('visibilitychange', () => {
  pointers.clear();
  last = undefined;
  resize();
});
function scale(factor) {
  zoom = Math.max(0.65, Math.min(1.85, zoom * factor));
  request();
}
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    scale(Math.exp(-0.0015 * e.deltaY * (e.deltaMode === 1 ? 16 : 1)));
  },
  { passive: false },
);
canvas.onpointerdown = (e) => {
  if (e.button !== 0 || pointers.size === 2) return;
  pointers.set(e.pointerId, e);
  canvas.setPointerCapture(e.pointerId);
};
function gap() {
  const [a, b] = pointers.values();
  return Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY));
}
canvas.onpointermove = (e) => {
  const old = pointers.get(e.pointerId);
  if (!old) return;
  const distance = pointers.size === 2 ? gap() : 0;
  pointers.set(e.pointerId, e);
  if (distance) return scale(gap() / distance);
  yaw -= (e.clientX - old.clientX) * 0.007;
  pitch = Math.max(-1.35, Math.min(1.35, pitch + (e.clientY - old.clientY) * 0.007));
  request();
};
canvas.onpointerup =
  canvas.onpointercancel =
  canvas.onlostpointercapture =
    (e) => pointers.delete(e.pointerId);
async function start() {
  if (!isSecureContext || !navigator.gpu) throw Error('WebGPU unavailable');
  const [{ default: init, createReef }, asset] = await Promise.all([
    import('./tide3d.js'),
    fetch('./reef.glb'),
  ]);
  if (!asset.ok) throw Error('GLB HTTP ' + asset.status);
  const [, bytes] = await Promise.all([init(), asset.arrayBuffer()]);
  host = await createReef(canvas, new Uint8Array(bytes));
  bar.max = host.duration();
  get('duration').textContent = host.duration().toFixed(2) + ' s';
  get('info').textContent =
    'glTF 2.0  ·  ' + host.triangles().toLocaleString('en-US') + ' 个三角形  ·  5 节骨骼';
  new ResizeObserver(resize).observe(canvas);
  window.addEventListener('resize', resize);
  resize();
  play(playing);
}
start().catch(stop);
