const el = (id) => document.getElementById(id);
const fire = (code, down) =>
  window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true }));
function tap(code) {
  fire(code, true);
  fire(code, false);
}
for (const b of document.querySelectorAll('button[data-key]'))
  b.onclick = () => {
    b.blur();
    tap(b.dataset.key);
  };
for (const b of document.querySelectorAll('button[data-hold]')) {
  b.onpointerdown = (e) => {
    b.setPointerCapture(e.pointerId);
    fire(b.dataset.hold, true);
  };
  b.onlostpointercapture = () => fire(b.dataset.hold, false);
}
document.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLButtonElement && ['Space', 'Enter'].includes(e.code))
    e.stopPropagation();
  else if (['Space', 'ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp'].includes(e.code))
    e.preventDefault();
});
el('retry').onclick = () => {
  el('retry').blur();
  tap(el('ui').dataset.mode === 'paused' ? 'KeyP' : 'KeyR');
};
let sound,
  muted = false;
// Combustion pulses, tyre noise and short dashboard signals. No music or sample downloads.
function audio() {
  if (sound || muted || !window.AudioContext) return;
  const ctx = new AudioContext(),
    bus = ctx.createGain();
  bus.connect(ctx.destination);
  bus.gain.value = 0;
  const osc = ctx.createOscillator(),
    filter = ctx.createBiquadFilter();
  osc.type = 'sawtooth';
  osc.frequency.value = 45;
  filter.frequency.value = 200;
  osc.connect(filter).connect(bus);
  osc.start();
  const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  for (let data = noise.getChannelData(0), i = 0; i < data.length; i++)
    data[i] = Math.random() * 2 - 1;
  const wash = ctx.createBufferSource(),
    wind = ctx.createBiquadFilter(),
    amount = ctx.createGain();
  wash.buffer = noise;
  wash.loop = true;
  wind.frequency.value = 690;
  wash.connect(wind).connect(amount).connect(bus);
  wash.start();
  function fx(pass) {
    const o = ctx.createOscillator(),
      g = ctx.createGain(),
      t = ctx.currentTime;
    o.type = pass ? 'sine' : 'triangle';
    o.frequency.value = pass ? 580 : 147;
    o.frequency.exponentialRampToValueAtTime(pass ? 970 : 38, t + 0.125);
    g.gain.value = pass ? 0.33 : 0.89;
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.43);
    o.connect(g).connect(bus);
    o.start();
    o.stop(t + 0.48);
  }
  let lastPass = 0,
    damage = 0;
  sound = (s) => {
    const at = ctx.currentTime;
    if (s.passes > lastPass) fx(true);
    if (s.damage > damage) fx(false);
    lastPass = s.passes;
    damage = s.damage;
    bus.gain.setTargetAtTime(s.mode === 'run' && !muted ? 0.097 : 0, at, 0.05);
    osc.frequency.setTargetAtTime(39 + s.speed * 2.15 + (s.speed % 10) * 3.7, at, 0.084);
    filter.frequency.setTargetAtTime(196 + s.speed * 7, at, 0.09);
    amount.gain.setTargetAtTime(0.18 + s.speed * 0.035, at, 0.083);
  };
}
addEventListener('pointerdown', audio);
addEventListener('keydown', audio);
el('audio').onclick = () => {
  el('audio').blur();
  muted = !muted;
  el('audio').textContent = muted ? '声音 · 关' : '声音 · 开';
  audio();
};
let first = true,
  mode = 'title';
function html(id, value) {
  const node = el(id);
  if (node.innerHTML !== value) node.innerHTML = value;
}
globalThis.tideView = (s, finish, gates, quality) => {
  if (first) {
    el('boot').hidden = true;
    el('ui').hidden = false;
    for (const g of gates) {
      const marker = document.createElement('i');
      marker.style.left = (g.at / finish) * 100 + '%';
      el('track').appendChild(marker);
    }
    first = false;
  }
  sound?.(s);
  html('quality', quality ? '画质 · 高' : '画质 · 流畅');
  if (mode !== s.mode) {
    mode = s.mode;
    el('ui').dataset.mode = mode;
    if (mode !== 'run' && mode !== 'title') {
      const pause = mode === 'paused';
      html('end', pause ? '途中暂停' : mode === 'win' ? '抵达东岸' : '港口已封闭');
      html(
        'report',
        (pause ? '剩余 ' + Math.ceil(finish - s.d) + ' 米' : '用时 ' + s.t.toFixed(2) + ' 秒') +
          '　/　信标 ' +
          s.passes +
          ' / 3　/　碰撞 ' +
          s.damage +
          ' 次<br>' +
          (pause
            ? '避开前车，大桥右侧封闭。'
            : s.demo
              ? '演示结束，轮到你了。'
              : mode === 'lost'
                ? '穿过青色信标可以争取更多时间。'
                : s.passes === 3 && !s.damage
                  ? '全信标通过，全程零碰撞。'
                  : '再跑一次，挑战全信标、零碰撞。'),
      );
      html('retry', pause ? '继续驾驶' : s.demo ? '亲自驾驶' : '再跑一次');
    }
  }
  if (mode !== 'run') return;
  html('time', Math.max(0, s.clock).toFixed(1) + '<small> S</small>');
  html('place', s.d < 107 ? '南港码头' : s.d < 379 ? '跨海大桥' : '东岸城区');
  html('hits', (s.demo ? '自动演示　/　' : '') + '信标　' + s.passes + ' / 3');
  html(
    'speed',
    (s.recovering ? 'R　' : '') +
      Math.round((s.speed + s.reverseSpeed) * 3.6) +
      '<small>KM/H</small>',
  );
  html('distance', '<small>距终点</small>' + Math.ceil(finish - s.d) + ' m');
  el('progress').style.width = (s.d / finish) * 100 + '%';
  const warning = s.d > 130 && s.d < 220 && s.x > -1.7;
  el('msg').classList.toggle('warn', warning || s.hit > 0);
  const next = gates.find((g) => g.at > s.d);
  const target =
    next && next.at - s.d < 73
      ? (Math.abs(s.x - next.x) < 1.94 ? '直行' : next.x < s.x ? '◀ 向左' : '向右 ▶') +
        '　/　信标 ' +
        Math.ceil(next.at - s.d) +
        ' m'
      : '';
  html(
    'msg',
    s.recovering
      ? s.braking
        ? '松开刹车继续倒车'
        : '倒车避让中'
      : s.blocked && s.hit <= 0
        ? '◀　点按左转，倒车脱困'
        : s.hit > 0
          ? s.feedback
          : warning
            ? '◀　右侧封闭　靠左通行'
            : s.flash > 0
              ? s.feedback
              : s.t < 3.3
                ? s.demo
                  ? '方向键随时接管'
                  : '自动巡航　/　左右转向'
                : target,
  );
};
