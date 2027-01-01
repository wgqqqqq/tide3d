import { GamePanel, type GameUI, type Level, type PanelPlacement } from '@tide3d/engine';
import type { View } from './camera';
import type { raidAt, result } from './watch';
import type { liveRoute, manifestForVehicle } from './world';

const ink = 0x101e2d;
const slate = 0x21374d;
const pale = 0xaec7da;
const paper = 0xfff3d8;
const orange = 0xffbd61;
const red = 0xff8167;
const mint = 0x7af5d9;
const inset = { left: 0.15, right: 0.15, top: 0.038, bottom: 0.072 };

interface Readout {
  manifest: ReturnType<typeof manifestForVehicle>;
  liveRoute: ReturnType<typeof liveRoute>;
  orderStatus: { arrivedTick: number | null; destinationStock: number };
  returning: boolean;
  tracking: boolean;
  diverted: boolean;
  bridgeClosed: boolean;
  allBlocked: boolean;
  raid: ReturnType<typeof raidAt>;
  cooldown: number;
  hp: number;
  repelled: number;
  outcome: ReturnType<typeof result>;
  oil: boolean;
  distance: number;
  saved: boolean;
  direction: [number, number];
  view: View;
}

function button(
  p: GamePanel,
  action: string,
  label: string,
  x: number,
  y: number,
  width: number,
  height: number,
  color = paper,
  fill = slate,
) {
  p.rect(x + 3, y + 3, width - 6, height - 6, fill)
    .rect(x + 3, y + height - 7, width - 6, 4, color === ink ? paper : 0x415b72)
    .button(action, x, y, width, height, { label, color, scale: 3, gap: 2 });
}

function drawPad(p: GamePanel, [ax, az]: Readout['direction'], view: View) {
  p.clear();
  const keys = [
    ['up', 0, -1],
    ['down', 0, 1],
    ['left', -1, 0],
    ['right', 1, 0],
  ] as const;
  const size = p.width / 3;
  for (const [action, dx, dz] of keys) {
    const x = (dx + 1) * size,
      y = (dz + 1) * size;
    const active = ax * dx + az * dz > 0;
    p.button(action, x, y, size, size, { hold: true }).rect(
      x + 2,
      y + 2,
      size - 4,
      size - 4,
      active ? mint : slate,
    );
    for (let i = 0; i < 7; i++) {
      for (const side of [-1, 1]) {
        p.rect(
          x + size / 2 - 4 + dx * (10 - 3 * i) + dz * i * 3 * side,
          y + size / 2 - 4 + dz * (10 - 3 * i) + dx * i * 3 * side,
          8,
          8,
          active ? ink : mint,
        );
      }
    }
  }
  const c = size * 1.5;
  p.rect(c - 35, c - 35, 70, 70, ink)
    .button('view', c - 37, c - 37, 74, 74)
    .text('VIEW', c, c - 20, { scale: 2, align: 'center', color: mint })
    .text(view === 'STREET' ? 'ROAD' : view, c, c + 5, { scale: 2, align: 'center', color: pale });
}

// All positions are panel pixels. The same anchored bounds control painting and
// hit testing, including on a retina surface or after a resize.
export function mountConsole(level: Level<'levels' | 'ui'>, ui: GameUI) {
  const panels: GamePanel[] = [];
  const mount = (
    width: number,
    height: number,
    anchor: Extract<PanelPlacement, { anchor: string }>['anchor'],
  ) => {
    const panel = new GamePanel(width, height);
    level.mount(panel, { anchor, width: width / 1280, margin: inset });
    panels.push(panel);
    return panel;
  };
  const freight = mount(496, 186, 'top-left');
  const watch = mount(416, 142, 'top-right');
  const pad = mount(228, 228, 'bottom-left');
  const actions = mount(426, 162, 'bottom-right');
  const end = mount(436, 186, 'center');
  let freightKey = '',
    watchKey = '',
    padKey = '',
    actionsKey = '';
  return {
    covers(u: number, v: number) {
      return panels.some((panel) => {
        const rect = ui.bounds(panel);
        return (
          panel !== end &&
          rect &&
          u >= rect.x &&
          u < rect.x + rect.width &&
          v >= rect.y &&
          v < rect.y + rect.height
        );
      });
    },
    update(r: Readout) {
      if (r.outcome !== 'guard') {
        for (const p of panels) p.clear();
        const won = r.outcome === 'won';
        const color = won ? mint : red;
        end
          .rect(0, 0, end.width, end.height, ink)
          .rect(0, 0, end.width, 6, color)
          .text(won ? 'BEACON LIT' : 'HARBOR LOST', 218, 23, { align: 'center', scale: 5, color })
          .text(`${won ? 'WON' : 'LOST'}  /  HP ${r.hp}  /  REPELLED ${r.repelled}`, 218, 77, {
            align: 'center',
            scale: 2,
            color: paper,
          });
        button(end, 'restart', 'PLAY AGAIN', 66, 108, 304, 70, ink, color);
        return;
      }
      const { manifest: m, liveRoute: route, orderStatus: order, raid } = r;
      const eta = route.blocked
        ? 'BLOCKED'
        : `${Math.ceil(route.remainingMeters!)}M  ETA ${Math.ceil(route.etaSec!)}S`;
      const receipt = order.arrivedTick === null ? 'IN TRANSIT' : `SIGNED T${order.arrivedTick}`;
      const path = `${r.returning ? 'BACK' : 'VIA'} ${route.routeNodes.join('-')}`;
      const key = [m.key, eta, receipt, order.destinationStock, path, r.tracking].join('/');
      if (key !== freightKey) {
        freightKey = key;
        freight
          .clear()
          .rect(0, 0, freight.width, 120, ink)
          .rect(0, 0, 6, 120, orange)
          .text(m.key, 17, 9, { scale: 3, color: orange })
          .text(`${m.driver} / ${m.cargo}`, 481, 13, { align: 'right', scale: 2, color: paper })
          .text(`${m.origin} ${m.originNode} TO ${m.destination} ${m.destinationNode}`, 17, 40, {
            scale: 2,
            color: pale,
          })
          .text(`${m.orderId}  ${receipt}  STOCK ${order.destinationStock}`, 17, 65, {
            scale: 2,
            color: pale,
          })
          .text(eta, 17, 91, { scale: 2, color: route.blocked ? red : mint })
          .text(path, 481, 91, { align: 'right', scale: 2, gap: 1, color: paper });
        button(freight, 'pick', 'SCAN', 0, 120, 156, 66);
        button(
          freight,
          'track',
          r.tracking ? 'KEEPER' : 'TRACK',
          156,
          120,
          184,
          66,
          r.tracking ? mint : paper,
        );
        button(freight, 'oil', 'OIL', 340, 120, 156, 66, orange);
      }
      const near = r.distance <= 22;
      const objective = r.oil
        ? near
          ? 'LIGHT THE BEACON'
          : `OIL READY / EAST ${Math.ceil(r.distance)}M`
        : r.allBlocked
          ? 'OPEN THE BRIDGES'
          : 'ESCORT THE OIL EAST';
      const warning = raid
        ? `RAID ${raid.wave}  ${raid.direction} ${Math.ceil(raid.distance)}M  ${Math.ceil(raid.remaining / 60)}S`
        : `REPELLED ${r.repelled}  /  ${r.tracking ? 'TRACKING' : 'ON GUARD'}`;
      const nextWatch = [r.hp, objective, warning, r.saved].join('/');
      if (nextWatch !== watchKey) {
        watchKey = nextWatch;
        watch
          .clear()
          .rect(0, 0, watch.width, watch.height, ink)
          .rect(0, 0, watch.width, 5, raid ? red : mint)
          .text('HP', 16, 27, { scale: 3, color: pale });
        for (let i = 0; i < 3; i++) watch.rect(65 + 29 * i, 26, 22, 23, i < r.hp ? mint : slate);
        button(watch, 'save', r.saved ? 'SAVED' : 'SAVE', 164, 7, 132, 63, r.saved ? mint : pale);
        button(watch, 'restart', 'RESET', 296, 7, 118, 63, pale);
        watch
          .text(objective, 16, 79, { scale: 3, gap: 2, color: r.oil ? mint : paper })
          .text(warning, 16, 114, { scale: 2, color: raid ? red : pale });
      }
      const nextPad = r.direction.join('/') + r.view;
      if (nextPad !== padKey) {
        padKey = nextPad;
        drawPad(pad, r.direction, r.view);
      }
      const ready = near && r.oil;
      const close = !!raid?.inRange && !r.cooldown;
      const nextActions = [
        r.diverted,
        r.bridgeClosed,
        r.allBlocked,
        route.nextClosure === null,
        r.cooldown,
        close,
        ready,
      ].join('/');
      if (nextActions !== actionsKey) {
        actionsKey = nextActions;
        actions.clear();
        button(
          actions,
          'divert',
          r.diverted ? 'UNDO' : 'DETOUR',
          0,
          0,
          142,
          70,
          r.diverted ? orange : route.nextClosure === null ? 0x7892a6 : paper,
        );
        button(
          actions,
          'bridge',
          r.bridgeClosed ? 'OPEN' : 'BRIDGE',
          142,
          0,
          142,
          70,
          r.bridgeClosed ? orange : paper,
        );
        button(
          actions,
          'blockAll',
          r.allBlocked ? 'OPEN 5' : 'LOCK 5',
          284,
          0,
          142,
          70,
          r.allBlocked ? orange : paper,
        );
        button(
          actions,
          'strike',
          r.cooldown ? 'WAIT' : 'STRIKE',
          0,
          70,
          213,
          92,
          close ? ink : red,
          close ? red : ink,
        );
        if (r.cooldown) actions.rect(5, 152, 203 * (1 - r.cooldown / 24), 5, red);
        button(
          actions,
          'ignite',
          'LIGHT',
          213,
          70,
          213,
          92,
          ready ? ink : orange,
          ready ? orange : ink,
        );
      }
    },
  };
}
