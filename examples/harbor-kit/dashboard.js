const $ = (q) => document.querySelector(q);
let items = [],
  index = 0;
const two = (i) => String(i).padStart(2, '0');
const ui = (globalThis.harborUI = {
  spin: false,
  list(rows) {
    items = rows;
    rows.forEach(([name], i) => {
      const b = document.createElement('button');
      b.textContent = name;
      b.onclick = () => ui.select(i);
      $('nav').appendChild(b);
    });
  },
  change(i, dimensions, color) {
    index = i;
    const [name, section, description] = items[i];
    $('h1').textContent = name;
    $('#num').textContent = section + '　/　' + two(i + 1);
    $('p').textContent = description;
    $('#dim').textContent = '宽 × 高 × 深　' + dimensions;
    $('#count').textContent = two(i + 1) + ' / ' + two(items.length);
    for (const [j, b] of [...$('nav').children].entries()) b.setAttribute('aria-pressed', i === j);
    $('nav').children[i].scrollIntoView({ inline: 'center', block: 'nearest' });
    $('#swatches').hidden = !color;
    check(color);
    $('#boot').hidden = true;
  },
});
function check(color) {
  for (const b of $('#swatches').children)
    b.setAttribute('aria-pressed', b.dataset.color === color);
}
for (const [name, color] of Object.entries({
  冰川蓝: '8eafbd',
  赤陶: 'b54521',
  朱红: 'f04317',
  珍珠白: 'e4e0d1',
  松石绿: '168b80',
  石墨: '283440',
})) {
  const b = document.createElement('button');
  b.title = name;
  b.setAttribute('aria-label', name);
  b.style.background = '#' + color;
  b.dataset.color = color;
  b.onclick = () => {
    ui.repaint(parseInt(color, 16));
    check(color);
  };
  $('#swatches').appendChild(b);
}
function spin(on) {
  ui.spin = on;
  $('#spin').textContent = on ? '停止旋转' : '自动旋转';
  $('#spin').setAttribute('aria-pressed', on);
}
$('#spin').onclick = () => spin(!ui.spin);
$('#prev').onclick = () => ui.select(index - 1);
$('#next').onclick = () => ui.select(index + 1);
$('#reset').onclick = () => {
  spin(false);
  ui.reset();
};
const pointers = new Map();
function separation() {
  const [a, b] = pointers.values();
  return Math.hypot(a.x - b.x, a.y - b.y);
}
addEventListener('pointerdown', (e) => {
  if (e.target.tagName !== 'CANVAS') return;
  e.target.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, e);
  spin(false);
});
addEventListener('pointermove', (e) => {
  const old = pointers.get(e.pointerId);
  if (!old) return;
  const before = pointers.size === 2 ? separation() : 0;
  pointers.set(e.pointerId, e);
  if (before) ui.scale((before - separation()) * 4);
  else ui.orbit(e.x - old.x, e.y - old.y);
});
addEventListener('lostpointercapture', (e) => pointers.delete(e.pointerId));
addEventListener('wheel', (e) => {
  if (e.target.tagName === 'CANVAS') ui.scale(e.deltaY);
});
