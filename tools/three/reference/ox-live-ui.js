import { GamePanel, GameUI } from '@tide3d/engine';
const ink = 0x141c2b,
  gold = 0xffca58,
  paper = 0xfff7e8,
  accent = 0xff653e,
  sea = 0x66e8d8,
  border = 0x303d52;
const stamp = (t) => {
  if (!Number.isFinite(t)) return '--:--.--';
  const n = Math.round(t * 100);
  return (
    String(Math.floor(n / 6000)).padStart(2, '0') +
    ':' +
    String(Math.floor(n / 100) % 60).padStart(2, '0') +
    '.' +
    String(n % 100).padStart(2, '0')
  );
};
const label = (color = paper, scale = 2, align = 'left') => ({
  color,
  scale,
  align,
});
const call = (text, primary = false) => ({
  label: text,
  scale: 3,
  color: primary ? ink : paper,
  background: primary ? gold : border,
});
const clamp = (p) => Math.min(1, Math.max(0, p));
const el = (id) => document.getElementById(id);

export function createPanels(game) {
  const { track, race, audio, playerBike: b } = game;
  const ui = new GameUI();
  const cache = new Map();
  // Panels share one reference viewport with their hit regions. Widgets
  // only repaint when their displayed data changes.
  function at(name, x, y, w, h, key, paint) {
    let entry = cache.get(name);
    if (!entry) {
      entry = { panel: new GamePanel(w, h) };
      cache.set(name, entry);
    }
    if (entry.key !== key) {
      paint(entry.panel.clear());
      entry.key = key;
    }
    ui.mount(entry.panel, {
      x: x / 1280,
      y: y / 800,
      width: w / 1280,
      height: h / 800,
    });
  }
  function main(phase) {
    const menu = phase === 'menu',
      pause = phase === 'paused';
    const key = phase + race.bestTime + race.player.finishTime;
    at('board', 36, 116, 442, 568, key, (p) => {
      p.rect(0, 0, 442, 568, ink)
        .rect(0, 0, 442, 8, accent)
        .text('TIDE3D / DOWNHILL', 24, 33, label(gold))
        .text('OX', 412, 28, label(paper, 3, 'right'))
        .text(menu ? 'OX ALPHA' : pause ? 'PAUSED' : 'FINISH', 22, 75, {
          ...label(paper, 8),
          italic: true,
        })
        .rect(24, 156, 392, 2, border);
      if (menu) {
        p.text(
          (track.length / 1000).toFixed(2) +
            ' KM / ' +
            track.wd.checkpoints.length +
            ' GATES / 4 RIDERS',
          24,
          188,
          label(sea),
        )
          .text('BEST  ' + stamp(race.bestTime), 24, 232, label(paper, 3))
          .text('WASD   STEER / PEDAL / BRAKE', 24, 294, label())
          .text('SHIFT  BOOST       SPACE  HOP', 24, 330, label())
          .text('1-6    TRICKS      Q / E  WHIP', 24, 366, label())
          .text('T      BACK ON TRACK', 24, 402, label());
      } else if (pause) {
        p.text(stamp(race.time), 24, 192, label(sea, 5))
          .text('P   RESUME       R   RESTART', 24, 266, label())
          .text('M   SOUND        T   RESCUE', 24, 304, label())
          .button('restart', 24, 365, 187, 56, { ...call('RESTART'), scale: 2 })
          .button('menu', 228, 365, 188, 56, { ...call('MENU'), scale: 2 });
      } else {
        const rows = el('res-table').querySelectorAll('tr');
        for (let i = 1; i < rows.length; i++) {
          const data = rows[i].querySelectorAll('td');
          const color = rows[i].classList.contains('me') ? gold : paper;
          p.text(i + ' ' + data[1].textContent, 24, 174 + 36 * (i - 1), label(color, 3)).text(
            data[2].textContent,
            415,
            174 + 36 * (i - 1),
            label(color, 3, 'right'),
          );
        }
        p.text(
          'TRICKS ' + b.runTrickTotal + ' / AIR ' + b.biggestAirHeight.toFixed(1) + ' M',
          24,
          328,
          label(sea),
        );
        if (b.biggestAirRecord?.length >= 4)
          p.button('replay', 24, 365, 187, 56, {
            ...call('V  REPLAY'),
            scale: 2,
          });
        p.button('menu', 228, 365, 188, 56, { ...call('MENU'), scale: 2 });
      }
      p.button(
        'primary',
        24,
        447,
        392,
        68,
        call(menu ? 'START RUN' : pause ? 'RESUME' : 'RIDE AGAIN', true),
      ).text('ENTER   /   ' + (pause ? 'RESUME' : 'START'), 24, 535, label());
    });
  }
  // Topographic route with all four live positions.
  const samples = track.samples;
  const xs = samples.map((s) => s.p.x),
    zs = samples.map((s) => s.p.z);
  const x0 = Math.min(...xs),
    x1 = Math.max(...xs),
    z0 = Math.min(...zs),
    z1 = Math.max(...zs);
  const map = ({ x, z }) => [14 + (152 * (x - x0)) / (x1 - x0), 13 + (140 * (z - z0)) / (z1 - z0)];
  const route = samples.map((s) => map(s.p));
  function raceHUD() {
    const r = race.player,
      rank = race.playerOrdinal(),
      cp = r.nextCp;
    const t = stamp(race.time),
      speed = Math.round(b.speedKmh),
      boost = clamp(b.boostMeter / 100);
    at('clock', 24, 24, 258, 102, t + rank + cp, (p) =>
      p
        .rect(0, 0, 258, 102, ink)
        .rect(0, 0, 6, 102, accent)
        .text(rank + ' / 4', 23, 16, label(gold, 3))
        .text('GATE ' + cp + '/' + track.wd.checkpoints.length, 244, 20, label(sea, 2, 'right'))
        .text(t, 22, 52, label(paper, 5)),
    );
    at(
      'speed',
      986,
      644,
      270,
      132,
      speed + ':' + Math.round(boost * 230) + ':' + b.runTrickTotal,
      (p) =>
        p
          .rect(0, 0, 270, 132, ink)
          .text(String(speed).padStart(3, '0'), 18, 16, {
            ...label(paper, 7),
            italic: true,
          })
          .text('KM/H', 248, 43, label(gold, 3, 'right'))
          .text('BOOST', 20, 83, label(gold))
          .text('TRICKS ' + b.runTrickTotal, 250, 83, label(sea, 2, 'right'))
          .rect(20, 108, 230, 9, border)
          .rect(20, 108, 230 * boost, 9, accent),
    );
    const racers = race.racers;
    at('map', 24, 578, 180, 198, racers.map((r) => r.hintIdx).join('/'), (p) => {
      p.rect(0, 0, 180, 198, ink);
      for (const [x, y] of route) p.rect(x - 1, y - 1, 3, 3, 0xa0b6c1);
      for (const s of track.wd.checkpoints) {
        const [x, y] = route[track.sampleIndexAtS(s)];
        p.rect(x - 3, y - 3, 7, 7, gold);
      }
      for (let i = racers.length - 1; i >= 0; i--) {
        const rr = racers[i];
        const [x, y] = route[rr.hintIdx];
        if (!i) p.rect(x - 7, y - 7, 14, 14, paper);
        p.rect(x - 4, y - 4, 9, 9, parseInt(rr.colorCss.slice(1), 16));
      }
      p.text(
        Math.round(clamp(r.progressS / track.length) * 100) + ' PCT',
        90,
        167,
        label(paper, 2, 'center'),
      );
    });
    let toast = '';
    if (game.state === 'countdown') toast = String(Math.ceil(race.countdownT));
    else if (race.time < 0.8) toast = 'GO!';
    else if (b.crashed) toast = 'CRASH';
    else if (el('wrongway').style.opacity === '1') toast = 'WRONG WAY / T';
    else if (b.activeTrickName && !b.onGround)
      toast = b.activeTrickName + ' / AIR ' + b.airTime.toFixed(1) + ' S';
    else if (el('trick-pop').classList.contains('show')) toast = el('trick-pop').textContent;
    else if (el('split-toast').classList.contains('show')) toast = el('split-toast').textContent;
    else if (b.airTime > 0.25) toast = 'AIR ' + b.airTime.toFixed(1) + ' S';
    if (toast)
      at('toast', 392, 36, 496, 68, toast, (p) =>
        p.rect(0, 0, 496, 68, ink).text(toast, 248, 20, {
          ...label(gold, 4, 'center'),
          maxWidth: 480,
          scale: toast.length > 19 ? 3 : 4,
        }),
      );
  }
  return {
    overlay(scene, camera, session) {
      ui.clear();
      if (game.state === 'replay' && session.phase !== 'paused' && session.phase !== 'menu') {
        at('replay', 392, 36, 496, 68, 1, (p) =>
          p
            .rect(0, 0, 496, 68, ink)
            .text('AIR REPLAY / SPACE TO SKIP', 248, 24, label(gold, 3, 'center')),
        );
      } else if (
        session.phase === 'menu' ||
        session.phase === 'paused' ||
        game.state === 'results'
      ) {
        main(session.phase === 'menu' ? 'menu' : session.phase === 'paused' ? 'paused' : 'results');
      } else raceHUD();
      at('sound', 1068, 24, 112, 54, audio.muted, (p) =>
        p.button('sound', 0, 0, 112, 54, {
          ...call(audio.muted ? 'M OFF' : 'M ON'),
          scale: 2,
        }),
      );
      if (session.playing)
        at('pause', 1192, 24, 64, 54, 1, (p) => p.button('pause', 0, 0, 64, 54, call('P')));
      return ui.overlay(scene, camera);
    },
    hit: (u, v) => ui.hit(u, v),
    dispose: () => {
      ui.clear();
      for (const item of cache.values()) item.panel.dispose();
      cache.clear();
    },
  };
}
