// Native view of the original application's state. Controls route back to its
// existing actions. The web host keeps the original DOM and CSS.
import { GamePanel } from '@tide3d/engine';

const ink = 0x0c2432,
  card = 0x173847,
  line = 0x284b59,
  white = 0xf6fffe,
  mist = 0xb2d2d8,
  mint = 0x82eac9,
  gold = 0xffd864;
const node = (id) => document.getElementById(id);
const text = (n) => n?.textContent?.replace(/\s+/g, ' ').trim() || '';
const list = (selector) => [...document.querySelectorAll('#panel-root ' + selector)];
const caption = (p, s, x, y, size = 24, color = white, w = p.width - x) =>
  p.text(s, x, y, { size, color, maxWidth: w });
const button = (p, action, label, x, y, w, highlight = false) =>
  p.button(action, x, y, w, 56, {
    label,
    size: 24,
    background: highlight ? gold : line,
    color: highlight ? ink : white,
  });
const plate = (p) => p.rect(0, 0, p.width, p.height, ink).rect(0, 0, 7, p.height, mint);

function paragraph(p, s, x, y, chars, limit, size = 24) {
  for (let i = 0; i < limit && s.length; i++, s = s.slice(chars))
    caption(p, s.slice(0, chars), x, y + i * (size + 12), size, mist);
}

function title(p, g) {
  plate(p);
  caption(p, 'YUQUAN   /   TIDE3D', 36, 38, 22, mint);
  caption(p, '求是之城', 32, 92, 68);
  caption(p, '浙江大学玉泉校区   ·   自由探索', 36, 192, 25, mist);
  p.rect(36, 253, 440, 2, line);
  caption(p, '已完成 ' + g.progress + ' 项委托     校园积分 ' + g.journal.score, 36, 284, 24);
  button(p, 'start', (g.hasRecord ? '继续探索' : '进入校园') + '     Enter', 36, 352, 440, true);
  button(p, 'how', '操作指南', 36, 423, 213);
  button(p, 'settings', '游戏设置', 263, 423, 213);
}

function missions(p, c, garage) {
  const { panel, g } = c;
  const choices = list(garage ? '.pick-ride' : '.list-job');
  const j = panel.job;
  plate(p);
  caption(p, garage ? '装备与载具' : '校园委托', 36, 30, 38);
  caption(p, '方向键选择   /   Enter 确认', 430, 42, 23, mist);
  const selected = choices.find((n) => n.classList.contains('selected'));
  for (const [i, n] of choices.entries()) {
    const active = n === selected,
      y = 102 + i * 45;
    p.button(n.dataset.act, 24, y, 374, 41, {
      label: text(n.querySelector('b')),
      size: 22,
      color: active ? ink : white,
      background: active ? mint : card,
    });
  }
  if (garage) {
    caption(p, text(selected?.querySelector('b')), 442, 126, 38, gold);
    paragraph(p, text(document.querySelector('.ride-preview p')), 442, 208, 17, 5);
    const ready = list('[data-act="summon"]').some((n) => !n.disabled);
    caption(p, ready ? '按 F 上下车，按 C 切换视角' : '当前暂不可用', 442, 398, 24, mint);
    if (ready) button(p, 'summon', '现在上车    Enter', 442, 566, 426, true);
  } else {
    caption(p, j.title, 442, 120, 35, gold, 430);
    caption(p, j.type + '   /   ' + j.spot, 442, 190, 24, mint, 430);
    paragraph(p, j.task, 442, 254, 17, 6);
    caption(
      p,
      '奖励  +' + j.prize + '    ' + (j.time ? '限时 ' + j.time + ' 秒' : '不限时'),
      442,
      498,
      24,
      white,
    );
    if (g.isLocked(j)) caption(p, '尚未解锁', 442, 578, 24, mist);
    else
      button(
        p,
        'startJob.' + j.id,
        g.active ? '重新挑战    Enter' : '接受委托    Enter',
        442,
        566,
        426,
        true,
      );
  }
  button(p, 'back', '返回', 442, 636, 426);
}

function page(p, c) {
  const { panel, g } = c,
    tab = panel.current;
  plate(p);
  const a = g.active;
  if (tab === 'pause') {
    caption(p, '已暂停', 34, 38, 40);
    caption(p, a?.job.title || '自由探索', 36, 112, 27, mint);
    button(p, 'back', '继续游戏    Enter', 36, 183, 440, true);
    if (a) {
      button(p, 'startJob.' + a.job.id, '重新挑战', 36, 252, 214);
      button(p, 'abort', '离开委托', 262, 252, 214);
    } else {
      button(p, 'missions', '委托册   J', 36, 252, 214);
      button(p, 'garage', '装备   B', 262, 252, 214);
    }
    button(p, 'settings', '设置', 36, 322, 214);
    button(p, 'progress', '进度', 262, 322, 214);
    button(p, 'leave', '回到标题', 36, 392, 440);
    caption(p, 'Esc 或退格键可继续', 36, 476, 21, mist);
    return;
  }
  if (tab === 'result') {
    const r = panel.result;
    caption(p, r.win ? '委托完成' : '挑战结束', 36, 34, 42, r.win ? mint : gold);
    caption(p, r.job.title, 36, 108, 28);
    caption(
      p,
      (r.hill ? '讲义 ' + r.hill.pages + ' / 17     ' : '') +
        r.time.toFixed(2) +
        ' 秒     +' +
        r.prize +
        ' 分',
      36,
      171,
      26,
      gold,
    );
    paragraph(p, r.reason, 36, 231, 18, 3);
    button(p, 'startJob.' + r.job.id, '重新挑战', 36, 374, 440, !r.win);
    button(p, 'back', '自由探索', 36, 443, 440, r.win);
    return;
  }
  if (tab === 'how') {
    caption(p, '操作指南', 36, 42, 40, mint);
    const lines = [
      'WASD 移动　方向键调整视角',
      'Shift 加速　空格跳跃或制动',
      'J 委托册　B 装备　M 地图',
      'E 互动　F 上下车　Q 特殊动作',
      'C 视角　T 天气　I 音效',
      'R 脱困或重置　Esc 暂停或返回',
    ];
    lines.forEach((s, i) => caption(p, s, 36, 128 + 49 * i, 24));
  } else if (tab === 'settings') {
    caption(p, '渲染与天气', 36, 42, 40, mint);
    const opts = list('[data-act^="quality."], [data-act^="weather."]');
    for (const [i, n] of opts.slice(0, 12).entries())
      button(
        p,
        n.dataset.act,
        text(n),
        36 + (i % 2) * 225,
        117 + Math.floor(i / 2) * 63,
        212,
        n.classList.contains('selected'),
      );
  } else if (tab === 'progress') {
    caption(p, '校园足迹', 36, 42, 40, mint);
    const { journal: j } = g;
    const lines = [
      '完成委托　' + Object.keys(j.jobs).length,
      '积分　' + j.score,
      '行程　' + j.km.toFixed(2) + ' km',
      '最高时速　' + j.topSpeed.toFixed(1) + ' km/h',
      '长板最佳　' + j.hillPages + ' 页',
      '发现地点　' + j.places.length,
    ];
    lines.forEach((s, i) => caption(p, s, 36, 125 + 49 * i, 24));
  } else {
    caption(p, text(list('h2, h3')[0]) || '校园活动', 36, 34, 32, mint, 430);
    paragraph(p, text(list('p')[0]), 36, 99, 18, 4);
    const opts = list('button[data-act]').filter(
      (n) => !n.disabled && n.dataset.act !== 'back' && !n.dataset.act.endsWith('Save'),
    );
    for (const [i, n] of opts.slice(0, 6).entries())
      button(
        p,
        n.dataset.act,
        text(n).slice(0, 8) || n.title,
        36 + (i % 2) * 225,
        258 + Math.floor(i / 2) * 65,
        212,
        i === 0,
      );
  }
  button(p, 'escape', '返回', 36, 508, 440);
}

function miniMap(p) {
  const src = node('mini');
  p.image(src.getContext('2d').getImageData(0, 0, src.width, src.height), 0, 0);
  p.button('map', 0, 0, p.width, p.height);
}

function nav(p, c) {
  const { active: a, journal: j } = c.g,
    b = a?.descent;
  plate(p);
  caption(p, a?.job.title || text(node('district')) || '自由探索', 24, 17, 26, white, 370);
  const summary = b
    ? '讲义 ' + b.count + ' / 17     ' + Math.ceil(a.remaining) + ' 秒'
    : a
      ? text(node('task').querySelector('small'))
      : '校园积分 ' + j.score + '    委托 ' + c.g.progress;
  caption(p, summary, 24, 60, 23, mint, 374);
  if (b) {
    for (let i = 0; i < 17; i++)
      p.rect(24 + 22 * i, 98, 18, 8, i >= b.cursor ? line : b.missed.includes(i) ? 0xe47563 : gold);
  }
  p.button('missions', 0, 0, p.width, p.height);
}

function hint(c) {
  const b = c.g.active?.descent;
  if (b) {
    if (!b.next) return '冲向终点';
    const side = b.next.side === -1 ? '左侧 A' : b.next.side === 1 ? '右侧 D' : '中间，松开方向';
    return (
      (b.cue ? '现在跳跃！  空格' : side + (b.next.jump ? '    蓝色讲义需跳跃' : '')) +
      '    ' +
      Math.ceil(b.gap) +
      ' m'
    );
  }
  const action = text(node('context')),
    prompt = text(node('prompt'));
  return action || prompt || 'WASD 移动     J 委托     B 装备     E 互动';
}

export function createCampusUI() {
  const cache = new Map();
  const atlas = document.createElement('canvas');
  atlas.width = 960;
  atlas.height = 600;
  let mapReady = false;
  let visible = [];
  function layer(key, x, y, w, h, tag, draw, width = w, height = h) {
    let entry = cache.get(key);
    if (!entry) {
      entry = { panel: new GamePanel(width, height), tag: null };
      cache.set(key, entry);
    }
    if (entry.tag !== tag) {
      draw(entry.panel.clear());
      entry.tag = tag;
    }
    visible.push({
      panel: entry.panel,
      bounds: { x: x / 1600, y: y / 1000, width: w / 1600, height: h / 1000 },
    });
  }
  return {
    show(c, muted, scene, camera) {
      // The original map reads its CSS size on open. Native has no CSS layout
      // engine, so give the canvas its panel dimensions before that happens.
      if (!mapReady) {
        const map = node('big-map');
        map.style.width = atlas.width + 'px';
        map.style.height = atlas.height + 'px';
        mapReady = true;
      }
      visible = [];
      const { g, panel: t } = c,
        a = g.active,
        b = a?.descent;
      const mode = c.mode(),
        tab = t.current;
      const key = [g.journal.score, g.progress, g.hasRecord].join('/');
      if (mode === 'title') layer('title', 74, 254, 514, 520, key, (p) => title(p, g));
      else if (tab === 'missions' || tab === 'garage')
        layer(
          'picker',
          344,
          135,
          912,
          730,
          tab +
            '/' +
            t.job.id +
            '/' +
            t.selectedRide +
            '/' +
            key +
            '/' +
            a?.job.id +
            '/' +
            g.p.grounded,
          (p) => missions(p, c, tab === 'garage'),
        );
      else if (tab === 'map') {
        layer('atlas', 320, 170, 960, 600, performance.now(), (p) => {
          const ctx = atlas.getContext('2d');
          ctx.drawImage(node('big-map'), 0, 0, 960, 600);
          p.image(ctx.getImageData(0, 0, 960, 600), 0, 0);
        });
        layer('locate', 320, 770, 960, 82, 1, (p) => {
          p.rect(0, 0, 960, 82, ink);
          caption(p, '© OpenStreetMap contributors', 16, 29, 18, mist);
          ['定位', '放大', '缩小', '返回'].forEach((s, i) =>
            button(p, ['locate', 'zoomIn', 'zoomOut', 'back'][i], s, 348 + i * 151, 13, 140),
          );
        });
      } else if (tab) {
        layer(
          'page',
          44,
          204,
          514,
          592,
          [
            tab,
            key,
            t.result?.time,
            g.options.weather,
            g.options.quality,
            text(node('panel-root')).slice(0, 200),
          ].join('/'),
          (p) => page(p, c),
        );
      } else if (mode === 'game') {
        const summary = [
          a?.job.id,
          Math.ceil(a?.remaining),
          b?.count,
          b?.cursor,
          text(node('district')),
          text(node('task').querySelector('small')),
          key,
        ].join('/');
        layer('nav', 34, 32, 414, 118, summary, (p) => nav(p, c));
        layer('map', 34, 708, 248, 248, Math.floor(performance.now() / 130), miniMap, 430, 430);
        const prompt = hint(c);
        layer('prompt', 481, 891, 638, 64, prompt, (p) =>
          button(p, 'interact', prompt, 0, 0, 638, !!b?.cue),
        );
        const n = Math.ceil(a?.countdown);
        if (n > 0)
          layer('count', 702, 297, 196, 134, n, (p) => {
            p.rect(0, 0, 196, 134, ink);
            p.text(String(n), 98, 18, {
              align: 'center',
              size: 92,
              color: gold,
            });
          });
        if (g.p.ride || g.p.gliding) {
          const speed = Math.round(g.currentSpeed * 3.6);
          layer('speed', 1300, 851, 266, 100, speed, (p) => {
            plate(p);
            caption(p, String(speed), 26, 18, 60, gold);
            caption(p, 'KM/H', 150, 42, 24, mist);
          });
        }
      } else
        layer('exit', 38, 893, 440, 62, mode, (p) =>
          button(p, 'escape', '退出当前模式    Esc', 0, 0, 440),
        );
      layer('tools', 1164, 32, 402, 56, mode + '/' + muted, (p) => {
        button(p, 'muteFx', muted ? '开启音效 I' : '静音 I', 244, 0, 158);
        if (mode === 'game') {
          button(p, 'missions', '委托 J', 0, 0, 110);
          button(p, 'pause', '暂停', 120, 0, 112);
        }
      });
      const cleanups = visible.map(({ panel, bounds }) => panel.overlay(scene, camera, bounds));
      return () => {
        for (const close of cleanups) close();
      };
    },
    hit(u, v) {
      for (const { panel, bounds } of visible) {
        const action = panel.hitViewport(u, v, bounds);
        if (action) return action;
      }
    },
    dispose() {
      for (const { panel } of cache.values()) panel.dispose();
      cache.clear();
    },
  };
}
