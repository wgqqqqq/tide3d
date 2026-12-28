const get = (id) => document.getElementById(id);
const canvas = get('lagoon'),
  message = get('message'),
  editor = get('editor');
const presets = [
  [0.1, 0.42],
  [0.94, 0.19],
  [0.01, 0.92],
];
const ranges = ['metal', 'rough', 'sun'].map(get);
const buttons = document.querySelectorAll('[data-finish]');
const pointers = new Map();
const fmt = (n) => n.toLocaleString('en-US');
function text(id, n) {
  const el = get(id);
  if (el.textContent !== String(n)) el.textContent = n;
}
let host,
  failed = false,
  playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
let scheduled = false,
  dirty = true,
  time = 0,
  previous = 0,
  next = 0,
  start = 0,
  frames = 0;
let yaw = 0,
  pitch = 0,
  zoom = 1;
function fail(e) {
  failed = true;
  message.hidden = false;
  message.textContent =
    '无法启动深海光场。请通过 HTTPS 或本机地址在支持 WebGPU 的浏览器中打开。\n' + e.message;
  canvas.dataset.error = e.message;
  console.error(e);
}
function request() {
  if (!host || failed || scheduled || document.hidden || editor.open) return;
  scheduled = true;
  requestAnimationFrame(frame);
}
function refresh() {
  dirty = true;
  next = 0;
  request();
}
function report(n) {
  text('visible', fmt(n));
  canvas.dataset.visible = n;
}
function frame(now) {
  scheduled = false;
  if (document.hidden || editor.open || failed) return;
  try {
    if (host.pending()) {
      const n = host.counts();
      if (n.length) report(n[0] + n[1]);
    }
    if (playing && previous) time += Math.min(0.1, (now - previous) / 1000);
    previous = now;
    const sample = !host.pending() && now >= next;
    if (dirty || sample || playing) {
      host.timeline(time);
      const portrait = innerWidth <= 840 && innerHeight >= 580;
      if (!host.draw(yaw, pitch, zoom * (portrait ? 1.12 : 1), sample)) {
        request();
        return;
      }
      dirty = false;
      if (sample) next = now + 450;
      const [total, batches, calls, bytes] = host.stats();
      const [classified, uniform, assets, roots, hits] = host.activity();
      const gpu = host.driven();
      if (!canvas.dataset.ready) {
        Object.assign(canvas.dataset, {
          ready: true,
          driven: gpu,
          total,
          batches,
          calls,
          assets,
          roots,
          hits,
        });
        document.querySelector('aside').hidden = document.querySelector('footer').hidden = false;
        message.hidden = true;
        get('source').disabled = false;
        text('mode', gpu ? 'WebGPU 间接绘制' : 'WebGPU 直接绘制');
        text('cache', assets + ' 份模型 · ' + roots + ' 个实例');
        text('draws', calls);
        text('total', fmt(total));
        if (!gpu) {
          text('counter', '提交实例');
          report(total);
        }
        // Show the steady state once after the initial upload, including paused scenes.
        dirty = true;
      }
      canvas.dataset.bytes = bytes;
      canvas.dataset.classified = classified;
      canvas.dataset.uniform = uniform;
      text('reuse', gpu ? batches - classified + ' / ' + batches : '—');
      text('upload', bytes >= 1024 ? (bytes / 1024).toFixed(1) + ' KiB' : fmt(bytes) + ' B');
      if (playing) {
        if (!start) start = now;
        else if (++frames && now - start > 650) {
          text('fps', Math.round((frames * 1000) / (now - start)) + ' FPS');
          frames = 0;
          start = now;
        }
      }
    }
    if (playing || dirty || host.pending() || next === 0) request();
  } catch (e) {
    fail(e);
  }
}
function size() {
  const scale = Math.min(1.75, devicePixelRatio);
  host?.resize(Math.round(canvas.clientWidth * scale), Math.round(canvas.clientHeight * scale));
  refresh();
}
function toggle(play) {
  playing = play;
  previous = frames = start = 0;
  get('icon').setAttribute('d', play ? 'M8 5v14m8-14v14' : 'M7 5l11 7-11 7Z');
  get('play').setAttribute('aria-label', play ? '暂停' : '播放');
  text('fps', play ? '' : '已暂停');
  refresh();
}
function finish() {
  const values = ranges.map((el, i) => {
    el.style.setProperty('--value', (100 * el.valueAsNumber) / Number(el.max) + '%');
    el.previousElementSibling.value = el.valueAsNumber.toFixed(i === 2 ? 1 : 2);
    return el.valueAsNumber;
  });
  buttons.forEach((b, i) =>
    b.setAttribute('aria-pressed', String(presets[i].every((v, j) => v === values[j]))),
  );
  host?.finish(...values);
  refresh();
}
function preset(n) {
  presets[n].forEach((v, i) => (ranges[i].value = v));
  finish();
}
buttons.forEach((b, i) => (b.onclick = () => preset(i)));
ranges.forEach((el) => (el.oninput = finish));
get('play').onclick = () => toggle(!playing);
get('reset').onclick = () => {
  get('sun').value = 3.9;
  preset(0);
};
function home() {
  yaw = pitch = 0;
  zoom = 1;
  refresh();
}
get('home').onclick = home;
function scale(k) {
  zoom = Math.max(0.68, Math.min(1.9, zoom * k));
  refresh();
}
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    scale(Math.exp(-Math.sign(e.deltaY) * 0.09));
  },
  { passive: false },
);
canvas.onpointerdown = (e) => {
  if (e.button !== 0 || pointers.size > 1) return;
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, e);
};
function gap() {
  const [a, b] = pointers.values();
  return Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY));
}
canvas.onpointermove = (e) => {
  const last = pointers.get(e.pointerId);
  if (!last) return;
  const distance = pointers.size === 2 ? gap() : 0;
  pointers.set(e.pointerId, e);
  if (distance) {
    scale(gap() / distance);
    return;
  }
  yaw = Math.max(-1.2, Math.min(1.2, yaw - (e.clientX - last.clientX) * 0.005));
  pitch = Math.max(-0.6, Math.min(0.6, pitch + (e.clientY - last.clientY) * 0.004));
  refresh();
};
canvas.onpointerup =
  canvas.onlostpointercapture =
  canvas.onpointercancel =
    (e) => pointers.delete(e.pointerId);
window.onkeydown = (e) => {
  if (
    editor.open ||
    e.repeat ||
    e.target.closest('input,select,button,a') ||
    e.ctrlKey ||
    e.altKey ||
    e.metaKey
  )
    return;
  if (e.code === 'Space') {
    e.preventDefault();
    toggle(!playing);
  }
  if (e.code === 'KeyR') home();
};
document.onvisibilitychange = () => {
  pointers.clear();
  previous = frames = start = 0;
  size();
};
function code() {
  const file = +get('file').value;
  const pre = get('code');
  pre.textContent = host.source(file);
  pre.parentElement.scrollTop = pre.parentElement.scrollLeft = 0;
  text('copy', '复制代码');
  text(
    'path',
    file === 3
      ? '这里展示仓库原文件。生成的项目会自动把模型路径改为 assets/reef.glb。'
      : '在引擎仓库运行 cargo tide run desktop lagoon 即可预览完整场景。',
  );
}
get('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(get('code').textContent);
    text('copy', '已复制');
  } catch {
    getSelection().selectAllChildren(get('code'));
    text('copy', '已选中，请复制');
  }
};
get('source').onclick = () => {
  code();
  editor.showModal();
};
get('file').onchange = code;
get('close').onclick = () => editor.close();
editor.onclose = () => {
  previous = frames = start = 0;
  refresh();
};
async function init() {
  if (!isSecureContext || !navigator.gpu) throw Error('WebGPU unavailable');
  const { default: load, createLagoon } = await import('./tide3d.js');
  await load();
  host = await createLagoon(canvas);
  new ResizeObserver(size).observe(canvas);
  window.onresize = size;
  size();
  finish();
  toggle(playing);
}
init().catch(fail);
