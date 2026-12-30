import { Game, GamePanel } from '@tide3d/engine';
import { Shift } from './dispatch';

const ink = 0x0c192b,
  white = 0xf2f8ff,
  mint = 0x67f5db,
  gold = 0xffbc4c,
  red = 0xff5560;
const faint = 0x9fb6cc;
const two = (n: number) => String(n).padStart(2, '0');

export function panel(game: Game<'ui'>) {
  const mount = (x: number, y: number, w: number, h: number) => {
    const p = new GamePanel(w, h);
    game.ui.mount(p, { x: x / 1280, y: y / 800, width: w / 1280, height: h / 800 });
    return p;
  };
  const logo = mount(32, 28, 251, 72);
  logo.rect(0, 0, 251, 72, ink);
  for (let i = 0; i < 3; i++)
    for (let y = 0; y < 36; y++)
      logo.rect(17 + 12 * i + Math.round((36 - y) / 3), 18 + y, 8, 1, i ? mint : gold);
  logo.text('PARCEL', 80, 13, { scale: 4, color: white });
  logo.text('DEPOT / 07', 82, 48, { scale: 2, color: mint });
  const order = mount(917, 28, 331, 91);
  const controls = mount(32, 717, 1216, 55);
  const status = mount(442, 642, 396, 49);
  let last = '',
    lastOrder = '';
  return (shift: Shift, close: boolean) => {
    const { tick, waiting } = shift.flow.stats;
    const { state, delivered, goal, closed } = shift;
    const active = state === 'moving',
      complete = state === 'complete';
    const seconds = Math.floor(tick / 60),
      tenth = Math.floor((tick % 60) / 6);
    const time = two(seconds) + '.' + tenth + 'S';
    const code = [time, delivered, goal, state].join();
    if (code !== lastOrder) {
      lastOrder = code;
      order.clear().rect(0, 0, 331, 91, ink);
      order.text('SHIPPED', 18, 14, { scale: 2, color: mint });
      order.text(two(delivered) + '/' + two(goal), 18, 38, { scale: 4, color: white });
      order.text(complete ? 'FINISH' : 'SHIFT', 309, 14, {
        scale: 2,
        color: faint,
        align: 'right',
      });
      order.text(time, 309, 38, { scale: 4, color: complete ? mint : white, align: 'right' });
      for (let i = 0; i < goal; i++) {
        const step = 298 / goal;
        order.rect(18 + i * step, 76, step - 4, 5, i < delivered ? mint : 0x33485d);
      }
    }
    const flash = active && tick - shift.lastDrop < 40;
    const key = [state, close, closed, waiting, shift.bulk, flash].join();
    if (last === key) return;
    last = key;
    status.clear();
    const badge = (message: string, color: number) => {
      status
        .rect(0, 0, 396, 49, color)
        .text(message, 198, 14, { scale: 3, color: ink, align: 'center' });
    };
    if (complete) badge('ORDER COMPLETE', mint);
    else if (flash) badge('+1  SHIPPED', mint);
    else if (closed) badge('BAY CLOSED / ROUTE B', red);
    const button = (action: string, x: number, width: number, label: string, color = white) => {
      controls
        .rect(x, 0, width, 55, ink)
        .text(label, x + width / 2, 20, { scale: 2, color, align: 'center' });
      controls.button(action, x, 0, width, 55);
    };
    controls.clear();
    if (active) {
      controls.rect(0, 0, 241, 55, ink).text(two(waiting) + '  YIELDING', 120, 20, {
        color: waiting ? gold : mint,
        scale: 2,
        align: 'center',
      });
    } else {
      controls
        .rect(0, 0, 241, 55, mint)
        .text(complete ? 'ENTER  NEXT ORDER' : 'ENTER  DISPATCH', 120, 20, {
          color: ink,
          scale: 2,
          align: 'center',
        });
      controls.button('dispatch', 0, 0, 241, 55);
    }
    button('gate', 247, 248, closed ? 'SPACE  REOPEN' : 'SPACE  CLOSE BAY', closed ? red : gold);
    button('camera', 501, 209, close ? 'C  OVERVIEW' : 'C  TRACK BOT');
    button('bulk', 908, 182, shift.bulk ? 'B  6 BOTS' : 'B  100 BOTS', mint);
    button('reset', 1096, 120, 'R  RESET');
  };
}
