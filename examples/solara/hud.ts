import { Game, GamePanel } from '@tide3d/engine';
import { center, length, pads, zone, closeTick, gap } from './course';
import { clock, Race } from './race';
import { liveries } from './cars';
import { clamp } from './kit';

const ink = 0x10132c,
  off = 0xfff6df,
  red = 0xff3954,
  gold = 0xffd04f,
  blue = 0x55ebf8,
  slate = 0x363951,
  pale = 0xcacbe6;
function plate(p: GamePanel, x: number, y: number, w: number, h: number, c: number) {
  for (let i = 0; i < h; i++) p.rect(x + Math.round((h - i) * 0.25), y + i, w, 1, c);
}
function pixel(
  p: GamePanel,
  value: string,
  x: number,
  y: number,
  scale: number,
  color = off,
  align: 'left' | 'center' | 'right' = 'left',
) {
  p.text(value, x, y, { color, scale, align, italic: true, gap: scale });
}
function label(
  p: GamePanel,
  value: string,
  x: number,
  y: number,
  size: number,
  color = off,
  align: 'left' | 'center' | 'right' = 'left',
) {
  p.text(value, x, y, { color, size, align });
}
function chevron(p: GamePanel, x: number, y: number, colour: number) {
  for (let j = 0; j < 22; j++) p.rect(x + 11 - Math.abs(j - 11), y + j, 7, 1, colour);
}
function badge(p: GamePanel, x: number, y: number) {
  for (const [i, c] of [red, 0xff8055, gold].entries()) plate(p, x + 16 * i, y, 11, 42, c);
}
function location(s: number) {
  const [x, , z] = center(s);
  return [92 + (x - 122) * 0.383, 87 + (z - 27) * 0.383] as const;
}
function circle(p: GamePanel, x: number, y: number, r: number, color: number) {
  for (let j = -r; j <= r; j++) {
    const l = Math.round(Math.sqrt(r * r - j * j));
    p.rect(x - l, y + j, l * 2 + 1, 1, color);
  }
}
function mapArt() {
  const data = new Uint8Array(184 * 174 * 4);
  const points = Array.from({ length: 520 }, (_, i) => location((i * length) / 520));
  for (const [r, c] of [
    [5.3, ink],
    [2.25, off],
  ]) {
    for (const [x, y] of points) {
      for (let j = Math.round(y) - 6; j <= y + 6; j++)
        for (let i = Math.round(x) - 6; i <= x + 6; i++) {
          const a = clamp(r + 0.5 - Math.hypot(i - x, j - y), 0, 1);
          if (!a) continue;
          const index = 4 * (184 * j + i);
          const mix = (d: number) =>
            Math.round(data[index + d] * (1 - a) + ((c >> ((2 - d) * 8)) & 255) * a);
          if (data[index + 3] < 255 && data[index + 3] >= 255 * a) continue;
          data[index] = mix(0);
          data[index + 1] = mix(1);
          data[index + 2] = mix(2);
          data[index + 3] = Math.max(data[index + 3], 255 * a);
        }
    }
  }
  return { data, width: 184, height: 174 };
}
export function dashboard(game: Game<'ui'>, touch: boolean) {
  const panel = (x: number, y: number, w: number, h: number) => {
    const p = new GamePanel(w, h);
    game.ui.mount(p, { x: x / 1440, y: y / 900, width: w / 1440, height: h / 900 });
    return p;
  };
  const brand = panel(942, 28, 498, 122),
    keys = panel(34, 661, 436, 214);
  const place = panel(0, 27, 332, 92),
    time = panel(1123, 27, 317, 90);
  const dial = panel(1096, touch ? 574 : 713, 344, 160),
    map = panel(0, touch ? 513 : 655, 244, 222),
    art = mapArt();
  const flag = panel(469, 64, 502, 368);
  const lane = panel(0, 117, 342, 76);
  const course = panel(1165, 652, 275, 223);
  const steer = touch ? panel(16, 739, 348, 159) : null,
    pedals = touch ? panel(1076, 739, 348, 159) : null;
  const known = new Map<GamePanel, string>();
  const dirty = (p: GamePanel, key: string) => {
    if (known.get(p) === key) return false;
    known.set(p, key);
    p.clear();
    return true;
  };
  return (r: Race, muted: boolean) => {
    const intro = r.mode === 'grid',
      driving = !intro;
    const start = String(intro);
    if (steer && pedals) {
      const code =
        start +
        String(r.paused) +
        r.mode +
        ['left', 'right', 'down', 'nitro'].map((k) => +game.input.held(k)).join('');
      for (const [p, actions] of [
        [steer, ['left', 'right']],
        [pedals, ['down', 'nitro']],
      ] as const) {
        if (dirty(p, code) && driving && !r.paused && r.mode !== 'finish') {
          for (const [i, a] of actions.entries()) {
            const x = i * 174,
              active = game.input.held(a),
              colour = active ? ink : a === 'nitro' ? blue : off;
            plate(p, x + 1, 8, 138, 130, active ? gold : ink);
            if (p === steer) {
              for (let j = -27; j <= 27; j++)
                p.rect(
                  x + 74 + (a === 'left' ? 1 : -1) * (Math.abs(j) - 14),
                  72 + j,
                  16,
                  1,
                  colour,
                );
            } else if (a === 'nitro') pixel(p, 'N2O', x + 84, 54, 5, colour, 'center');
            else label(p, '刹车', x + 86, 53, 32, colour, 'center');
            p.button(a, x, 0, 174, 159, { hold: true });
          }
        }
      }
    }
    if (dirty(brand, start) && intro) {
      plate(brand, 34, 7, 464, 76, red);
      plate(brand, 24, 0, 480, 77, ink);
      badge(brand, 49, 17);
      pixel(brand, 'SOLARA', 110, 14, 7);
      pixel(brand, 'GP', 381, 14, 7, gold);
      plate(brand, 151, 77, 350, 38, gold);
      label(brand, '日落飞驰    /    落霞湾海岸赛', 184, 83, 20, ink);
    }
    if (dirty(keys, start + muted + r.best) && intro) {
      plate(keys, 0, 78, 357, 123, ink);
      plate(keys, 360, 78, 4, 123, red);
      plate(keys, 8, 7, 306, 64, red);
      plate(keys, 0, 0, 306, 64, gold);
      chevron(keys, 32, 21, ink);
      chevron(keys, 48, 21, ink);
      label(keys, '开始比赛', 81, 14, 28, ink);
      pixel(keys, touch ? 'TAP' : 'ENTER', 217, 25, 2, ink);
      keys.button('start', 0, 0, 320, 69);
      label(
        keys,
        touch ? '自动油门   左手控制转向' : 'W   油门     S   刹车     A / D   转向',
        32,
        90,
        19,
      );
      label(
        keys,
        touch ? '右手刹车或释放氮气' : '空格   氮气      P   暂停      R   重开',
        24,
        126,
        19,
      );
      const sub = r.best ? '个人最佳   ' + clock(r.best) : '压过蓝色箭头补充氮气';
      label(
        keys,
        sub + (touch ? '' : '     M  ' + (muted ? '打开声音' : '静音')),
        16,
        166,
        16,
        pale,
      );
    }
    if (dirty(course, start) && intro) {
      course.image(art, 52, 0);
      circle(course, 52 + location(0)[0], location(0)[1], 7, ink);
      circle(course, 52 + location(0)[0], location(0)[1], 5, gold);
      pixel(course, '02', 29, 186, 3, gold);
      pixel(course, 'LAPS', 76, 191, 2);
      pixel(course, '06', 144, 186, 3, gold);
      pixel(course, 'CARS', 191, 191, 2);
    }
    if (dirty(place, start + r.rank + r.lap) && driving) {
      plate(place, -26, 0, 166, 77, ink);
      plate(place, 142, 0, 7, 77, red);
      plate(place, 153, 0, 7, 77, gold);
      pixel(place, String(r.rank), 25, 12, 7, gold);
      pixel(place, '/6', 80, 38, 3);
      plate(place, 169, 0, 106, 48, ink);
      pixel(place, 'LAP', 188, 18, 2, pale);
      pixel(place, r.lap + '/2', 232, 18, 2, gold);
    }
    if (dirty(time, r.mode + muted + Math.floor(r.time / 3)) && driving) {
      plate(time, 17, 0, 305, 55, ink);
      pixel(time, clock(r.time), 119, 13, 4);
      pixel(time, 'TIME', 44, 21, 2, gold);
      plate(time, 116, 55, 200, 30, muted ? red : ink);
      label(
        time,
        touch
          ? muted
            ? '开启声音      暂停'
            : '静音       暂停'
          : muted
            ? 'M  恢复声音    P  暂停'
            : 'M  静音    P  暂停',
        294,
        59,
        15,
        off,
        'right',
      );
      time.button('mute', 119, 55, 107, 30).button('pause', 226, 55, 90, 30);
    }
    const speed = Math.round(r.you.v * 3.6),
      energy = Math.ceil(r.juice / 5);
    if (dirty(dial, start + speed + '/' + energy + '/' + r.boost) && driving) {
      plate(dial, 64, 0, 298, 92, ink);
      pixel(dial, String(speed).padStart(3, '0'), 83, 13, 9, r.boost ? blue : off);
      pixel(dial, 'KM/H', 263, 60, 2, gold);
      plate(dial, 13, 92, 335, 44, ink);
      pixel(dial, 'N2O', 35, 108, 2, blue);
      for (let j = 0; j < 20; j++)
        plate(dial, 89 + 11.4 * j, 104, 8.9, 21, j < energy ? (r.boost ? off : blue) : slate);
    }
    const warning = !r.manual && r.time < closeTick;
    const tone = warning ? gold : r.closed ? red : 0x50ffba;
    const ahead = gap(zone.start, r.you.s);
    const meters = (warning || r.closed) && ahead > 0 && ahead < 250 ? Math.ceil(ahead / 5) * 5 : 0;
    const { waiting, passes } = r.flow.stats;
    const status = warning ? '右道即将施工' : r.closed ? '右道封闭  靠左' : '双道开放';
    const show = r.mode === 'race' && !r.paused;
    if (dirty(lane, [show, status, meters, waiting, passes].join('/')) && show) {
      plate(lane, -20, 0, 283, 37, tone);
      plate(lane, -20, 37, 256, 30, ink);
      label(lane, status, 19, 5, 20, ink);
      if (meters)
        pixel(lane, meters + 'M', 250, 10, 2, ink, 'right');
      label(lane, '对手  ' + waiting + ' 排队   /   ' + passes + ' 次超车', 17, 41, 15, off);
      plate(lane, 269, 0, 56, 37, ink);
      label(lane, touch ? (r.closed ? '放行' : '封道') : 'C', 301, 5, 18, tone, 'center');
      lane.button('closure', 0, 0, 339, 67);
    }
    if (dirty(map, r.mode + '/' + tone + '/' + Math.floor(r.time / 5)) && driving) {
      map.image(art, 31, 19);
      for (let s = zone.start; s <= zone.end; s += 5) {
        const [x, y] = location(s);
        circle(map, 31 + x, 19 + y, 3, tone);
      }
      for (const pad of pads)
        circle(map, 31 + location(pad.s)[0], 19 + location(pad.s)[1], 2, blue);
      for (let i = 5; i >= 0; i--) {
        const [u, v] = location(r.cars[i].s),
          x = u + 31,
          y = v + 19;
        circle(map, x, y, i ? 6 : 9, ink);
        circle(map, x, y, i ? 4 : 7, i ? liveries[i] : off);
        if (!i) circle(map, x, y, 5, red);
      }
    }
    const state = r.paused
      ? 'pause'
      : r.mode === 'lights'
        ? 'count' + Math.ceil(r.lights / 42)
        : r.mode === 'finish'
          ? 'finish'
          : r.hint
            ? r.message
            : '';
    if (dirty(flag, state)) {
      if (r.paused || r.mode === 'finish') {
        const done = !r.paused;
        plate(flag, 10, 40, 449, 254, red);
        plate(flag, 4, 32, 449, 254, ink);
        badge(flag, 79, 60);
        pixel(
          flag,
          done ? (r.rank === 1 ? 'VICTORY' : 'FINISH') : 'PAUSED',
          145,
          61,
          6,
          done ? gold : off,
        );
        if (done) {
          label(
            flag,
            '第 ' + r.rank + ' 名   /   6      ·      ' + clock(r.time),
            255,
            125,
            26,
            off,
            'center',
          );
          label(
            flag,
            (r.newBest ? '新纪录！   ' : '个人最佳   ') + clock(r.best),
            252,
            168,
            21,
            blue,
            'center',
          );
        } else {
          label(
            flag,
            touch ? '左侧转向     右侧刹车或加速' : 'W  油门     S  刹车     A / D  转向',
            254,
            126,
            20,
            off,
            'center',
          );
          label(
            flag,
            touch ? '点击这里重新比赛' : '空格  氮气    C  封道或放行    R  重开',
            248,
            162,
            20,
            pale,
            'center',
          );
        }
        plate(flag, 101, 212, 264, 48, gold);
        if (touch && !done) flag.button('restart', 116, 158, 261, 44);
        label(
          flag,
          touch ? (done ? '再来一局' : '继续比赛') : done ? '再来一局    R' : '继续比赛    P',
          238,
          222,
          22,
          ink,
          'center',
        );
        flag.button(done ? 'restart' : 'pause', 99, 208, 280, 61);
      } else if (r.mode === 'lights') {
        const value = Math.ceil(r.lights / 42);
        plate(flag, 195, 4, 94, 82, ink);
        pixel(flag, String(value), 245, 12, 9, gold, 'center');
        for (let i = 0; i < 3; i++)
          plate(flag, 191 + 31 * i, 78, 28, 9, i < 4 - value ? red : slate);
      } else if (r.hint > 0) {
        const size = state === 'GO!' ? 6 : 3,
          w = state.length * 6 * size + 52;
        plate(flag, 244 - w / 2, 21, w, size * 7 + 24, state === 'NITRO  +30' ? blue : gold);
        pixel(flag, state, 248, 33, size, ink, 'center');
      }
    }
  };
}
