import { openScene, labels } from './host.js';
const $ = (id) => document.getElementById(id);
const requested = new URLSearchParams(location.search).get('scene');
const name = Object.hasOwn(labels, requested) ? requested : 'instancing_scatter';
const pick = name === 'instancing_raycast';
const initial = {
  instancing_scatter: 221,
  performance_renderbundle: 221,
  lights_dynamic: 221,
  geometry_cube: 78,
  instancing_dynamic: 228,
  instancing_raycast: 0,
}[name];
$(name).setAttribute('aria-current', 'page');
document.title = labels[name] + ' · Tide3D 对照台';
const slider = $('timeline');
const codes = { js: 'three.js · 上游原始脚本', rs: 'Tide3D · Rust 场景' };
const notes = {
  instancing_scatter:
    '2,000 朵花沿环面结生长。两边共用 Flower.glb，左侧为 WebGL 2，右侧为 WebGPU。',
  performance_renderbundle:
    '4,010 个物体，15 种几何。左侧重放渲染包，右侧自动选择直接绘制，按几何体合并成 15 次绘制。',
  lights_dynamic: '两盏点光源照亮 100 个高细分物体。两侧共用 50 组材质参数，可观察高光与暗部。',

  geometry_cube: '两端使用同一张 crate.gif。观察旋转时的木纹和远处边缘。',
  instancing_dynamic: '10,000 个立方体共用运动轨迹。左侧用室内环境贴图，右侧用环境光和方向光。',
  instancing_raycast: '在任一画面划过球体着色，拖动可旋转。两端同步测试最近交点。',
};
$('note').textContent = notes[name];
document.body.classList.toggle('pick', pick);
let x = 1,
  y = 1,
  yaw = 0,
  pitch = 0,
  tick = initial,
  active = false,
  raf,
  js,
  rs;
let drag = null,
  code = '';
function show(title, value, info = false) {
  $('stills').hidden = true;
  $('copy').hidden = false;
  code = value;
  $('text').textContent = value;
  $('text').classList.toggle('info', info);
  $('dialog-title').textContent = title;
  $('copy').textContent = '复制';
  document.querySelector('dialog').showModal();
  $('text').scrollTop = 0;
}
$('close').onclick = () => document.querySelector('dialog').close();
$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(code);
    $('copy').textContent = '已复制';
  } catch {
    const sel = getSelection();
    sel.selectAllChildren($('text'));
    $('copy').textContent = '请手动复制';
  }
};
for (const button of document.querySelectorAll('[data-src]'))
  button.onclick = async () => {
    const k = button.dataset.src;
    const res = await fetch('./' + name + (k === 'rs' ? '.rs' : '') + '.txt');
    show(codes[k], await res.text());
  };
function stop(err) {
  active = false;
  $('error').hidden = false;
  $('error').textContent = '无法绘制，请使用支持 WebGPU 的浏览器访问 localhost。' + err.message;
}
function draw() {
  if (!rs) return;
  const args = [tick, x, y, yaw, pitch];
  const a = js.frame(...args),
    b = rs.frame(...args);
  slider.value = tick;
  slider.style.setProperty('--pos', tick / 7.2 + '%');
  $('tick').textContent = String(tick).padStart(3, '0') + ' 帧';
  if (pick)
    $('summary').textContent =
      a === b ? (a === -1 ? '未命中' : '命中实例 #' + a) : '拾取差异  ' + a + ' / ' + b;
  document.body.dataset.tick = tick;
}
let start = 0;
function loop(now) {
  if (!active) return;
  tick = Math.floor((now - start) * 0.06) % 720;
  if (pick) yaw = (tick * Math.PI) / 360;
  try {
    draw();
  } catch (e) {
    stop(e);
    return;
  }
  raf = requestAnimationFrame(loop);
}
function play(next) {
  cancelAnimationFrame(raf);
  active = next;
  $('symbol').setAttribute('d', active ? 'M4 3h4v14H4zm8 0h4v14h-4z' : 'M5 3v14l12-7z');
  $('play').setAttribute('aria-label', active ? '暂停' : '播放');
  if (active) {
    start = performance.now() - tick / 0.06;
    raf = requestAnimationFrame(loop);
  }
}
$('play').onclick = () => play(!active);
$('reset').onclick = () => {
  if (pick) {
    location.reload();
    return;
  }
  play(false);
  tick = initial;
  draw();
};
slider.oninput = () => {
  play(false);
  tick = +slider.value;
  if (pick) yaw = (tick * Math.PI) / 360;
  draw();
};
addEventListener('keydown', (e) => {
  if (e.code === 'Space' && e.target === document.body && !document.querySelector('dialog').open) {
    e.preventDefault();
    $('play').click();
  }
});
if (pick)
  for (const c of [$('js'), $('rs')]) {
    const move = (e) => {
      const box = c.getBoundingClientRect();
      x = (2 * (e.clientX - box.left)) / box.width - 1;
      y = 1 - (2 * (e.clientY - box.top)) / box.height;
      if (drag) {
        yaw = drag.yaw - (2 * Math.PI * (e.clientX - drag.x)) / box.height;
        pitch = Math.max(
          -2.12,
          Math.min(0.91, drag.pitch + (2 * Math.PI * (e.clientY - drag.y)) / box.height),
        );
        tick = Math.round(((((yaw * 360) / Math.PI) % 720) + 720) % 720);
      }
      if (!active) draw();
    };
    c.onpointerdown = (e) => {
      play(false);
      drag = { x: e.clientX, y: e.clientY, yaw, pitch };
      c.setPointerCapture(e.pointerId);
      move(e);
    };
    c.onpointermove = move;
    c.onpointerleave = () => {
      x = y = 1;
    };
    c.onlostpointercapture = () => {
      drag = null;
    };
  }
function details(manifest, result) {
  const loc = manifest.scenes[name];
  $('backend').textContent = 'JavaScript · ' + loc.backend;
  $('upstream').href =
    'https://github.com/mrdoob/three.js/blob/' + manifest.revision + '/' + loc.file;
  if (
    !result ||
    result.build !== manifest.build ||
    result.revision !== manifest.revision ||
    !result.scenes[name]
  ) {
    $('pending').hidden = false;
    $('compare').hidden = true;
    return;
  }
  const test = result.scenes[name];
  $('images').hidden = false;
  $('images').onclick = () => {
    const stills = $('stills');
    const frame = test.frames[0].tick;
    show(
      '第 ' + frame + ' 帧 · 视觉差异',
      '下方大图将逐通道绝对差放大 4 倍。黑色表示完全一致。任一通道相差超过 16 的像素占 ' +
        test.visual.over16 +
        '%。',
      true,
    );
    $('copy').hidden = true;
    stills.hidden = false;
    stills.replaceChildren();
    for (const [kind, label] of [
      ['js', 'three.js'],
      ['rs', 'Tide3D'],
      ['diff', 'RGB 绝对差 × 4'],
    ]) {
      const item = document.createElement('figure'),
        img = new Image(),
        cap = document.createElement('figcaption');
      img.src = './' + name + '-' + kind + '.png';
      img.alt = label;
      cap.textContent = label;
      item.append(img, cap);
      stills.append(item);
    }
  };
  $('machine').textContent =
    'Chrome ' +
    result.chrome.split('.')[0] +
    '  ·  ' +
    (result.os === 'darwin arm64' ? 'macOS arm64' : result.os) +
    '  ·  ' +
    result.adapter.vendor +
    ' ' +
    result.adapter.architecture;
  const mib = (n) => (n / 1048576).toFixed(2) + ' MiB';
  if (!pick)
    $('summary').textContent = '固定帧 RGB 平均误差  ' + test.visual.mae.toFixed(2) + ' / 255';
  for (const engine of ['js', 'rs']) {
    const s = test[engine];
    const tr = document.createElement('tr');
    for (const value of [
      engine === 'js' ? 'three.js' : 'Tide3D',
      (engine === 'js' ? loc.official : loc.rs) + ' 行',
      s.fps.toFixed(1),
      s.rafP95.toFixed(2) + ' ms',
      s.submitP50.toFixed(3) + ' ms',
      s.batchP50 == null ? '—' : s.batchP50.toFixed(3) + ' ms',
      mib(s.heapBytes),
      engine === 'js' ? '—' : mib(s.wasmBytes),
    ]) {
      const td = document.createElement('td');
      td.textContent = value;
      tr.append(td);
    }
    $('measure').append(tr);
  }
  $('method').onclick = () =>
    show(
      '如何读这组数据',
      `three.js ${manifest.three} · ${manifest.revision.slice(0, 10)}
${loc.file.split('/').pop()} · ${test.js.instances.toLocaleString()} 个实例

每端各 ${result.passes} 轮，每轮在新页面预热 ${result.warmup} 帧，采集 ${result.count} 帧。顺序先 JS 后 Rust，再反向。两端都使用 768 × 512 画布。页面只加载对应引擎。上面的双画面不参与计时。

平均 FPS 由相邻浏览器动画回调的时间差计算。P95 表示 95% 的帧间隔不超过该值。提交 P50 是 CPU 更新并发出渲染调用的中位耗时，未同步等待 GPU。

同为 WebGPU 时，额外连续提交 ${result.batchFrames} 帧，等待渲染队列完成，再除以帧数。每轮 ${result.batchesPerPass} 组，报告中位数，包含 CPU 和 GPU 工作，不含等待屏幕刷新。

JS 堆为两次主动回收后使用量的较大值。Wasm 单列当前线性内存容量。浏览器还报告后备存储，可能包含 Wasm。三者不相加，均无法代表显存或总进程内存。

上游脚本 ${loc.official} 行，受控 JS 适配版 ${loc.js} 行，Rust 场景 ${loc.rs} 行，另有可复用的随机数工具 ${loc.shared} 行。均去掉空行和整行注释。上游包含浏览器初始化，Rust 由公共宿主负责窗口与输入，代码量只能作为参考。

固定帧各 RGB 通道绝对差均值为 ${test.visual.mae} / 255。任一通道差超过 16 的像素占 ${test.visual.over16}%。${pick ? '两轮定时路径逐帧校验拾取编号。' : ''}`,
      true,
    );
}
try {
  const manifest = await (await fetch('./manifest.json')).json();
  const result = await (await fetch('./results.json')).json().catch(() => null);
  details(manifest, result);
  [js, rs] = await Promise.all(['js', 'rs'].map((k) => openScene($(k), name, k)));
  draw();
  $('play').disabled = false;
  document.body.dataset.ready = 'true';
} catch (e) {
  stop(e);
}
