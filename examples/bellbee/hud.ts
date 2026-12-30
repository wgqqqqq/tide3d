import { GamePanel, type Game, type Level } from '@tide3d/engine';
import { count, type Garden, type Flower } from './garden';

const ink = 0x10213a, dark = 0x09182b, teal = 0x214d5b;
const paper = 0xfff4d7, gold = 0xffdc74, mint = 0x8bf8d1;
const coral = 0xff8a95, soft = 0x92bbc0;

function line(p: GamePanel, text: string, x: number, y: number, scale: number, color: number) {
  p.text(text, x, y, { scale, color });
}
function center(p: GamePanel, text: string, y: number, scale: number, color: number) {
  line(p, text, Math.round((p.width - (text.length * 6 - 1) * scale) / 2), y, scale, color);
}

function card(p: GamePanel, x: number, y: number, w: number, h: number, color: number) {
  p.rect(x + 6, y + 4, w - 12, h, dark).rect(x, y + 10, w, h - 12, dark);
  p.rect(x + 6, y, w - 12, h, color).rect(x, y + 6, w, h - 12, color);
}

function bee(p: GamePanel) {
  [
    '  W   W  ',
    ' WWW WWW ',
    ' WWW WWW ',
    '  YYYYY  ',
    ' YYYYYYY ',
    ' YIYYYIY ',
    ' YYYYYYY ',
    '  IIIII  ',
    '  YYYYY  ',
    '    I    ',
  ].forEach((row, j) => {
    for (let i = 0; i < row.length; i++) {
      const c = row.charAt(i);
      if (c !== ' ') p.rect(8 + 6 * i, 2 + 6 * j, 6, 6, c === 'I' ? ink : c === 'Y' ? gold : paper);
    }
  });
}

function arrow(p: GamePanel, action: string, x: number, y: number, dx: number, dy: number) {
  card(p, x, y, 64, 60, teal);
  for (let row = 0; row < 6; row++) {
    const n = row < 4 ? row : 1;
    for (let col = -n; col <= n; col++) {
      const i = x + 29 + 5 * (col * dy + dx * (3 - row));
      const j = y + 28 + 5 * (col * dx + dy * (3 - row));
      p.rect(i, j, 5, 5, paper);
    }
  }
  p.button(action, x, y, 64, 62);
}

function drawPad(p: GamePanel) {
  center(p, 'WASD   ARROWS', 0, 2, paper);
  arrow(p, 'up', 72, 26, 0, -1);
  arrow(p, 'left', 0, 94, -1, 0);
  arrow(p, 'right', 144, 94, 1, 0);
  arrow(p, 'down', 72, 162, 0, 1);
  p.rect(94, 114, 20, 20, teal).rect(100, 120, 8, 8, mint);
}

export function makeHud(game: Game<'ui'>, level: Level<'ui'>) {
  // Pixel lettering is shared between the native and web hosts, without a font asset.
  const logo = new GamePanel(310, 116);
  const goal = new GamePanel(650, 104);
  const meters = new GamePanel(264, 122);
  const pad = new GamePanel(208, 228);
  const commands = new GamePanel(244, 204);
  const status = new GamePanel(520, 96);
  const margin = 0.042;
  level.mount(logo, { anchor: 'top-left', width: 0.222, margin });
  level.mount(goal, { anchor: 'top', width: 0.46, margin });
  level.mount(meters, { anchor: 'top-right', width: 0.19, margin });
  level.mount(pad, { anchor: 'bottom-left', width: 0.16, margin });
  level.mount(commands, { anchor: 'bottom-right', width: 0.178, margin });
  level.mount(status, { anchor: 'bottom', width: 0.375, margin });
  drawPad(pad);

  function paint(state: Garden, targets: Flower[], notice = '') {
    logo.clear();
    bee(logo);
    line(logo, 'BELLBEE', 79, 13, 5, gold);
    line(logo, '0' + state.stage, 19, 79, 3, paper);
    for (let i = 0; i < count; i++) logo.rect(71 + i * 14, 84, 9, 9, i < state.stage ? gold : teal);
    line(logo, state.spec.name, 131, 79, 3, mint);

    goal.clear();
    center(goal, 'OPEN EVERY FLOWER', 5, 5, paper);
    const hint = state.stage === 1 ? 'RING TO FLIP FLOWERS IN THE CIRCLE'
      : state.stage === 2 ? 'A SECOND RING CLOSES A BLOOM' : 'LEAVE EVERY PETAL OPEN';
    center(goal, hint, 64, 3, mint);
    meters.clear();
    card(meters, 0, 0, 264, 116, ink);
    line(meters, 'RINGS', 19, 20, 3, gold);
    for (let k = 0; k < state.spec.rings; k++) {
      const color = k < state.left ? gold : teal;
      const x = 218 - 29 * k;
      meters.rect(x + 6, 18, 12, 4, color).rect(x + 4, 22, 16, 14, color)
        .rect(x, 36, 24, 4, color).rect(x + 9, 41, 6, 4, color);
    }
    meters.rect(18, 56, 226, 2, teal);
    line(meters, 'BLOOMS', 19, 76, 3, paper);
    line(meters, String(state.opened), 155, 72, 4, mint);
    line(meters, 'OF ' + state.flowers.length, 185, 79, 2, soft);

    const playing = state.phase === 'playing';
    const lost = state.phase === 'lost';
    const won = state.phase === 'won';
    const canUndo = (playing || lost) && state.history.length > 0;
    commands.clear();
    const label = playing ? 'RING' : lost ? 'RETRY' : won ? 'AGAIN' : 'NEXT';
    card(commands, 0, 0, 244, 83, playing && !targets.length ? soft : gold);
    center(commands, label, 12, 5, ink);
    center(commands, 'SPACE', 57, 2, ink);
    commands.button('jump', 0, 0, 244, 83);
    card(commands, 0, 94, 244, 47, canUndo ? teal : ink);
    center(commands, 'Z  UNDO', 106, 3, canUndo ? paper : soft);
    if (canUndo) commands.button('undo', 0, 94, 244, 47);
    card(commands, 0, 152, 244, 47, teal);
    center(commands, won ? 'R  NEW GAME' : 'R  RETRY', 164, 3, paper);
    commands.button('restart', 0, 152, 244, 47);

    status.clear();
    if (!playing) {
      card(status, 0, 0, 520, 90, ink);
      center(status, lost ? 'OUT OF RINGS' : won ? 'GARDEN IN BLOOM' : 'POND IN BLOOM', 11, 4, lost ? coral : gold);
      center(status, lost ? 'SPACE TO RETRY OR Z TO UNDO'
        : won ? 'ALL THREE PONDS COMPLETE' : 'SPACE FOR THE NEXT POND', 57, 2, paper);
      status.button('jump', 0, 0, 520, 90);
    } else if (notice || !targets.length) {
      center(status, notice || 'FLY NEAR A FLOWER', 30, 4, paper);
      center(status, 'MOVING IS FREE', 74, 2, mint);
    } else {
      const closing = targets.filter(f => f.open).length;
      center(status, 'NEXT RING', 9, 2, soft);
      line(status, (targets.length - closing) + ' OPEN', 57, 46, 4, mint);
      status.rect(256, 41, 3, 38, teal);
      line(status, closing + ' CLOSE', 307, 46, 4, closing ? coral : paper);
    }
  }

  function bounds() {
    return {
      pad: game.ui.bounds(pad) ?? null,
      commands: game.ui.bounds(commands) ?? null,
      status: game.ui.bounds(status) ?? null,
    };
  }
  return { paint, bounds };
}
