const get = (id) => document.getElementById(id);
const canvas = get('orbit'),
  editor = get('editor'),
  status = get('loading');
const fmt = (n) => n.toLocaleString('en-US');
const text = (id, value) => {
  const el = get(id);
  if (el.textContent !== String(value)) el.textContent = value;
};
let host,
  failed = false,
  scheduled = false,
  dirty = true;
let playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
let fit = 1,
  yaw = 0,
  pitch = 0.32,
  zoom = 1,
  driven = true,
  last = 0,
  frames = 0,
  since = 0,
  nextSample = 0;
const pointers = new Map();
function fail(e) {
  failed = true;
  status.hidden = false;
  status.textContent =
    '无法显示星环。请使用支持 WebGPU 的浏览器，通过 HTTPS 或本机地址打开。\n' + e.message;
  canvas.dataset.error = e.message;
  console.error(e);
}
function request() {
  if (!host || failed || document.hidden || scheduled || editor.open) return;
  scheduled = true;
  requestAnimationFrame(frame);
}
function change() {
  dirty = true;
  nextSample = 0;
  request();
}
function resize() {
  const scale = Math.min(2, devicePixelRatio);
  const w = Math.round(canvas.clientWidth * scale),
    h = Math.round(canvas.clientHeight * scale);
  // Reserve room for the readout on tablet-sized landscape windows.
  fit = canvas.clientWidth > 720 ? Math.min(1, 0.75 + (canvas.clientWidth - 720) / 2000) : 1;
  host?.resize(w, h);
  change();
}
function report(high, low) {
  const total = Number(canvas.dataset.instances);
  text('high', fmt(high));
  text('low', fmt(low));
  text('culled', fmt(total - high - low));
  get('near').style.width = (100 * high) / total + '%';
  get('far').style.width = (100 * low) / total + '%';
  canvas.dataset.high = high;
  canvas.dataset.low = low;
}
function frame(now) {
  scheduled = false;
  if (!host || failed || document.hidden || editor.open) return;
  try {
    if (host.pending()) {
      const counters = host.counts();
      if (counters.length && driven) report(...counters);
    }
    const dt = last ? Math.max(0, Math.min(0.1, (now - last) / 1000)) : 0;
    last = now;
    if (playing && !pointers.size) yaw = (yaw + dt * 0.063) % (Math.PI * 2);
    const sample = driven && !host.pending() && now >= nextSample;
    if (playing || dirty || sample) {
      if (!host.draw(yaw, pitch, zoom * fit, sample)) {
        request();
        return;
      }
      if (sample) nextSample = now + 350;
      dirty = false;
      const [total, batches, draws, uploaded] = host.stats();
      canvas.dataset.instances = total;
      canvas.dataset.uploaded = uploaded;
      canvas.dataset.calls = draws;
      canvas.dataset.driven = host.driven();
      if (!canvas.dataset.ready) {
        canvas.dataset.ready = 'true';
        get('source').disabled = false;
        if (!host.driven()) {
          driven = false;
          get('gpu').disabled = true;
          get('gpu').setAttribute('aria-checked', 'false');
          get('lod').disabled = true;
        }
        status.hidden = true;
        document.querySelector('main').classList.add('ready');
      }
      text('mode', host.driven() ? 'GPU 间接绘制' : '直接绘制');
      text('total', fmt(total));
      text('batches', batches);
      text('calls', draws);
      text('bytes', uploaded >= 1024 ? (uploaded / 1024).toFixed(1) + ' KiB' : uploaded + ' B');
      if (!host.driven()) report(total, 0);
      if (playing) {
        if (!since) since = now;
        else if (++frames && now - since >= 650) {
          text('fps', Math.round((1000 * frames) / (now - since)) + ' FPS');
          since = now;
          frames = 0;
        }
      }
    }
    if (playing || host.pending() || (nextSample === 0 && driven)) request();
  } catch (e) {
    fail(e);
  }
}
function configure() {
  if (!host || failed) return;
  try {
    host.configure(Number(get('population').value), Number(get('lod').value), driven);
    get('gpu').setAttribute('aria-checked', String(driven));
    get('lod').disabled = !driven;
    delete canvas.dataset.high;
    delete canvas.dataset.low;
    change();
  } catch (e) {
    fail(e);
  }
}
function toggle(value) {
  playing = value;
  get('glyph').setAttribute('d', playing ? 'M8 5v14m8-14v14' : 'M7 5l11 7-11 7Z');
  const label = playing ? '暂停' : '自动环绕';
  get('play').setAttribute('aria-label', label);
  get('play').title = label + ' (空格)';
  text('fps', playing ? '' : '已暂停');
  frames = since = last = 0;
  request();
}
function reset() {
  yaw = 0;
  pitch = 0.32;
  zoom = 1;
  change();
}
function scale(by) {
  zoom = Math.min(2.4, Math.max(0.48, zoom * by));
  change();
}
get('population').onchange = get('lod').onchange = configure;
get('gpu').onclick = () => {
  driven = !driven;
  configure();
};
get('play').onclick = () => toggle(!playing);
get('reset').onclick = reset;
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    scale(Math.exp(Math.min(0.5, Math.max(-0.5, -e.deltaY * (e.deltaMode ? 16 : 1) * 0.0015))));
  },
  { passive: false },
);
function gap() {
  const [a, b] = pointers.values();
  return Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
}
canvas.onpointerdown = (e) => {
  if (e.button !== 0 || pointers.size >= 2) return;
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
};
canvas.onpointermove = (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  const distance = pointers.size === 2 ? gap() : 0;
  const dx = e.clientX - p.x,
    dy = e.clientY - p.y;
  p.x = e.clientX;
  p.y = e.clientY;
  if (distance) {
    scale(gap() / distance);
    return;
  }
  if (!dx && !dy) return;
  yaw -= dx * 0.005;
  pitch = Math.min(1.4, Math.max(-1.4, pitch + dy * 0.005));
  change();
};
canvas.onlostpointercapture =
  canvas.onpointercancel =
  canvas.onpointerup =
    (e) => pointers.delete(e.pointerId);
window.addEventListener('keydown', (e) => {
  if (editor.open || e.ctrlKey || e.altKey || e.metaKey || e.target.closest('select,button,a'))
    return;
  if (e.code === 'Space') {
    e.preventDefault();
    if (!e.repeat) toggle(!playing);
  } else if (e.code === 'KeyR') reset();
  else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
    yaw += e.code === 'ArrowLeft' ? -0.05 : 0.05;
    change();
  }
});
document.addEventListener('visibilitychange', () => {
  pointers.clear();
  last = frames = since = 0;
  resize();
});
let source = '';
function showCode() {
  const n = Number(get('file').value);
  source = host.source(n);
  const code = get('code');
  code.replaceChildren();
  for (const part of source.split(
    /(0x[0-9a-fA-F]+|\b(?:use|let|move|pub|fn|mut|for|in|if|else|mod|struct|impl)\b)/g,
  )) {
    if (!part) continue;
    const el = document.createElement(
      part.startsWith('0x') ? 'em' : /^[a-z]+$/.test(part) ? 'b' : 'span',
    );
    el.textContent = part;
    code.append(el);
  }
  code.parentElement.scrollTop = code.parentElement.scrollLeft = 0;
  text('copy', '复制源码');
  text(
    'description',
    [
      '这个例子会创建一个旋转方块。把 cube 换成 sphere、torus 或 cone 即可更换形状。',
      '星环示例入口。把它保存为 src/main.rs，再把 common/orbit.rs 保存到 src/common/orbit.rs。',
      '星球、冰粒与星空只生成一次。每帧仅更新相机朝向，GPU 负责筛选实例和选择精度。',
    ][n],
  );
}
get('file').onchange = showCode;
get('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(source);
    text('copy', '已复制');
  } catch {
    const r = document.createRange();
    r.selectNodeContents(get('code'));
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(r);
    text('copy', '已选中，请复制');
  }
};
get('source').disabled = true;
get('source').onclick = () => {
  showCode();
  editor.showModal();
};
get('close').onclick = () => editor.close();
editor.onclose = () => {
  last = frames = since = 0;
  change();
};
async function start() {
  if (!isSecureContext || !navigator.gpu) throw Error('WebGPU unavailable');
  const { default: init, createObservatory } = await import('./tide3d.js');
  await init();
  host = await createObservatory(canvas);
  new ResizeObserver(resize).observe(canvas);
  window.addEventListener('resize', resize);
  resize();
  toggle(playing);
  configure();
}
start().catch(fail);
