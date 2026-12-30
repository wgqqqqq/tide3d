const $ = (key) => document.getElementById(key);
let previous = false;
$('compare').hidden = !report.baseline;
$('compare').onclick = () => {
  previous = !previous;
  $('compare').textContent = previous ? '返回本轮实测' : '显示上轮实测';
  $('compare').setAttribute('aria-pressed', previous);
  records(chapter);
};
const names = ['Umbra', 'Slipstream', 'Nacre', 'Kinetic'];
const accents = ['#ffaf70', '#77f2fd', '#ffa0ca', '#86ecc5'];
const hosts = {
  three: ['three.js', 'WebGL 2'],
  web: ['Tide3D', 'WebGPU'],
  native: ['Tide3D', 'Metal'],
};
const tabs = [...document.querySelectorAll('nav button')];
const engines = [...document.querySelectorAll('[data-host]')];
const scene = {};
let mode,
  chapter,
  draw,
  playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
let t = 0,
  x = 0,
  y = 0,
  last = 0,
  history = [],
  updated = 0,
  dirty = false,
  drag;
const graph = $('graph').getContext('2d');

function trace() {
  const w = graph.canvas.width,
    h = graph.canvas.height;
  const project = (v) => h * (1 - Math.min(v / 45, 1));
  graph.clearRect(0, 0, w, h);
  graph.fillStyle = '#69727e';
  for (let i = 0; i < w; i += 16) graph.fillRect(i, project(1000 / 60), 7, 2);
  if (!history.length) return;
  graph.beginPath();
  for (const [stamp, value] of history)
    graph.lineTo(w * (1 - (last - stamp) / 2000), project(value));
  graph.lineWidth = 3;
  graph.strokeStyle = accents[chapter];
  graph.stroke();
  const intervals = history.map((r) => r[1]).sort((a, b) => a - b);
  const avg = intervals.reduce((a, b) => a + b, 0) / intervals.length;
  $('fps').textContent = (1000 / avg).toFixed(1);
  $('stats').textContent =
    '平均 ' +
    avg.toFixed(1) +
    ' ms · P99 ' +
    intervals[Math.ceil(intervals.length * 0.99) - 1].toFixed(1) +
    ' ms';
}
function reset() {
  history = [];
  last = 0;
  updated = 0;
  dirty = true;
  $('fps').textContent = '—';
  $('stats').textContent = playing ? '正在采样' : '已暂停';
  trace();
  const label = playing ? '暂停' : '播放';
  $('play').setAttribute('aria-label', label);
  $('play')
    .querySelector('path')
    .setAttribute('d', playing ? 'M5 3h5v18H5zM14 3h5v18h-5z' : 'M5 2L21 12 5 22Z');
}
async function switchTo(host) {
  mode = host;
  engines.forEach((b) => b.setAttribute('aria-pressed', b.dataset.host === host));
  for (const id of ['web', 'three']) $(id).hidden = id !== host;
  draw = null;
  $('message').textContent = '正在初始化渲染器';
  try {
    scene[host] ??= (host === 'web' ? web : three).create($(host));
    const renderer = await scene[host];
    if (mode !== host) return;
    draw = renderer;
    reset();
    $('message').textContent = '';
  } catch (e) {
    console.error(e);
    if (mode === host) $('message').textContent = '当前渲染器不可用，请切换到另一条路径';
  }
}
function change(index) {
  chapter = index;
  $('compare').hidden = !report.baseline?.rows.some((row) => row.chapter === index);
  if ($('compare').hidden) {
    previous = false;
    $('compare').textContent = '显示上轮实测';
    $('compare').setAttribute('aria-pressed', false);
  }
  t = x = y = 0;
  document.documentElement.style.setProperty('--accent', accents[index]);
  document.querySelector('h1').textContent = names[index];
  tabs.forEach((b, i) => b.setAttribute('aria-pressed', i === index));
  records(index);
  reset();
}
function records(index) {
  $('transforms').hidden = previous || index !== 3 || !report.transforms;
  const { meta, rows } = previous ? report.baseline : report;
  $('title').textContent =
    tabs[index].lastChild.textContent + (previous ? ' · 上轮实测' : ' · 本轮实测');
  $('info').textContent = meta.adapter + '  /  1080p  /  GPU 能耗采样 2 × 480 帧';
  const current = rows.filter((r) => r.chapter === index);
  const metric = (r, k) =>
    '<span class="meter"><i style="width:' +
    (100 * r[k]) / Math.max(...current.map((a) => a[k])) +
    '%"></i></span>';
  const entry = (r) => {
    const record = report.rows.find((a) => a.chapter === index && a.host === r.host);
    const visit = previous ? record.priorVisits : record.visits;
    return visit
      ? visit.reentry.toFixed(2) +
          ' ms<small class="pair">' +
          visit.over +
          ' / ' +
          visit.returns +
          '</small>'
      : '—';
  };
  document.querySelector('tbody').innerHTML = current
    .map(
      (r) => `<tr>
   <td>${hosts[r.host][0]}${r.systemCpuBusy.some((v) => v >= 0.83) ? ' †' : ''}<small>${hosts[r.host][1]}</small></td>
   <td>${metric(r, 'serial')}${r.serial.toFixed(1)}</td>
   <td>${r.p99.toFixed(2)} ms</td>
   <td>${r.paced.toFixed(1)}</td>
   <td>${r.jank}</td>
   <td>${r.watts.toFixed(2)} W${r.idleWarning ? ' ‡' : ''}<small class="pair">${r.samples.map((v) => v.toFixed(2)).join(' / ')}</small></td>
   <td>${metric(r, 'mj')}${r.mj.toFixed(1)} mJ</td>
   <td>${entry(r)}</td>
   <td>${r.host === 'three' ? '基准' : r.mae.toFixed(3)}</td>
 </tr>`,
    )
    .join('');
  $('methods').textContent =
    `${meta.adapter} · macOS ${meta.os} · Chrome ${meta.chrome} · three.js r188 · 无 MSAA · 预热 ${meta.warm} 帧 · 同帧截图 ${meta.stills[index]} s`;
  $('power').innerHTML = current
    .map(
      (r) =>
        hosts[r.host].join(' ') +
        '　两轮 ' +
        r.samples.map((s) => s.toFixed(2)).join(' / ') +
        ' W　各轮前后空闲 ' +
        r.idleSamples.map((v) => v.toFixed(2)).join(' / ') +
        ' W　末帧开始至整批完成 ' +
        r.finalDrainMs.map((v) => v.toFixed(1)).join(' / ') +
        ' ms　同期全机 CPU 忙碌率 ' +
        r.systemCpuBusy.map((v) => Math.round(v * 100) + '%').join(' / '),
    )
    .join('<br>');
  const lines = [
    meta.tide.slice(0, 7) +
      ' · ' +
      (meta.maxInFlight ? '最多 ' + meta.maxInFlight + ' 帧在途' : '末帧统一等待'),
  ];
  if (!$('compare').hidden) {
    const native = ({ rows }) => rows.find((r) => r.chapter === index && r.host === 'native');
    const a = native(report.baseline),
      b = native(report);
    const pair = (key, places = 1) => a[key].toFixed(places) + ' → ' + b[key].toFixed(places);
    lines.push(
      'Metal 上轮 → 本轮',
      '串行 ' + pair('serial') + ' FPS',
      '60 Hz 档 ' + pair('paced') + ' FPS',
      '每帧 ' + pair('mj') + ' mJ',
    );
  }
  $('revision').textContent = lines.join('　 /　');
}
function tick(now) {
  if (draw && (playing || dirty) && !document.hidden) {
    if (last && playing) {
      const gap = now - last;
      t = (t + gap * 0.001) % 8;
      history.push([now, gap]);
      while (history.length && history[0][0] < now - 2000) history.shift();
    }
    if (playing) last = now;
    draw(chapter, t, x, y);
    dirty = false;
    if (history.length && now - updated > 200) {
      trace();
      updated = now;
    }
  }
  requestAnimationFrame(tick);
}
tabs.forEach((b, i) => (b.onclick = () => change(i)));
engines.forEach((b) => (b.onclick = () => switchTo(b.dataset.host)));
$('play').onclick = () => {
  playing = !playing;
  reset();
};
window.addEventListener('keydown', (e) => {
  if (e.repeat || e.metaKey || e.altKey || e.ctrlKey) return;
  if (e.code === 'Space') $('play').click();
  else if (e.code === 'KeyA') switchTo(mode === 'web' ? 'three' : 'web');
  else if (/^Digit[1234]$/.test(e.code)) change(Number(e.code.slice(-1)) - 1);
  else return;
  e.preventDefault();
});
for (const id of ['web', 'three']) {
  const c = $(id);
  c.onpointerdown = (e) => {
    c.setPointerCapture(e.pointerId);
    drag = { x, y, a: e.clientX, b: e.clientY };
  };
  c.onpointermove = (e) => {
    if (!drag) return;
    const clamp = (n) => Math.max(-1, Math.min(1, n));
    x = clamp(drag.x + (2 * (e.clientX - drag.a)) / c.clientWidth);
    y = clamp(drag.y - (2 * (e.clientY - drag.b)) / c.clientHeight);
    dirty = true;
  };
  c.onlostpointercapture = () => {
    drag = null;
  };
}
document.addEventListener('visibilitychange', reset);
change(0);
switchTo(navigator.gpu ? 'web' : 'three');
requestAnimationFrame(tick);
