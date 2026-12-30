import { GamePanel, type Level } from '@tide3d/engine';
import type { Combat, CombatEnemy } from '@tide3d/engine/kits';
const ink = 0x0c203a,
  teal = 0x63f7e9,
  gold = 0xffc254,
  red = 0xff6044,
  muted = 0x31536a;
// Cut corners on the HUD plates without a host font or canvas dependency.
function plate(p: GamePanel, x: number, y: number, w: number, h: number, color = ink) {
  p.rect(x, y + 10, w, h - 20, color);
  for (let i = 0; i < 10; i++)
    p.rect(x + 10 - i, y + i, w - 10 + i, 1, color).rect(x, y + h - i - 1, w - 10 + i, 1, color);
}
export function hud(level: Level<'ui'>) {
  const top = new GamePanel(1200, 142),
    keys = new GamePanel(1200, 74),
    result = new GamePanel(620, 290);
  level.mount(top, { x: 0.032, y: 0.041, width: 0.936, height: 0.1775 });
  level.mount(keys, { x: 0.032, y: 0.865, width: 0.936, height: 0.0925 });
  level.mount(result, { x: 0.2578, y: 0.278, width: 0.4844, height: 0.3625 });
  plate(keys, 0, 16, 226, 54);
  keys.text('WASD   MOVE', 19, 32, { scale: 3 });
  plate(keys, 236, 16, 129, 54);
  keys.button('interact', 236, 16, 129, 54, { label: 'E CENTER', color: teal, scale: 2 });
  plate(keys, 375, 16, 130, 54);
  keys.button('lock', 375, 16, 130, 54, { label: 'L LOCK', color: gold, scale: 2, hold: true });
  for (const [id, title, x, w, color] of [
    ['dodge', 'Q DASH', 625, 150, teal],
    ['jump', 'SPACE JUMP', 786, 209, 0xffffff],
    ['attack', 'F FIRE', 1006, 194, gold],
  ] as const) {
    plate(keys, x, 0, w, 74, color);
    keys.button(id, x, 0, w, 74, {
      label: title,
      scale: id === 'attack' ? 4 : 3,
      hold: id === 'attack',
      color: ink,
    });
  }
  let last = '';
  return (
    combat: Combat,
    archon: CombatEnemy,
    z: number,
    loot: number,
    goal: string,
    outcome: string,
    time: number,
    best: number,
    evades: number,
  ) => {
    const boss = z < -27.45 && archon.hp > 0;
    const { hp, shield, kills, dodgeCooldownTicks } = combat;
    const charge = Math.floor((1 - dodgeCooldownTicks / 54) * 10);
    const key = [
      hp,
      shield,
      kills,
      loot,
      goal,
      outcome,
      boss,
      archon.hp,
      archon.shield,
      charge,
    ].join();
    if (key === last) return;
    last = key;
    top.clear();
    plate(top, 0, 0, 277, 93);
    top.text('SKYBREAK', 20, 13, { italic: true, scale: 4, gap: 6 });
    for (let i = 0; i < 5; i++)
      top.rect(20 + i * 41, 51, 37, 12, i < hp ? (hp < 3 ? red : teal) : muted);
    top.rect(227, 51, 31, 12, shield ? gold : muted);
    top.text('DASH', 20, 71, { scale: 2, color: teal });
    for (let i = 0; i < 10; i++) top.rect(84 + i * 18, 75, 14, 5, i < charge ? teal : muted);
    plate(top, 924, 0, 276, 83);
    top
      .text('DRONES', 943, 14, { scale: 3 })
      .text(kills + ' / 5', 1180, 14, { scale: 3, align: 'right', color: teal })
      .text('RELICS', 943, 47, { scale: 3 })
      .text(loot + ' / 3', 1180, 47, { scale: 3, color: gold, align: 'right' });
    plate(top, 1072, 92, 128, 34);
    top.button('restart', 1072, 92, 128, 34, { label: 'R RETRY', scale: 2 });
    const danger = goal === 'DODGE NOW';
    plate(top, 370, 0, 460, 50, danger ? red : ink);
    top.text(goal, 600, 14, { align: 'center', scale: 3, color: danger ? 0xffffff : gold });
    if (boss) {
      plate(top, 370, 44, 460, 31);
      top.text('ARCHON', 382, 51, { scale: 2, color: gold });
      for (let i = 0; i < 16; i++)
        top.rect(
          470 + 21 * i,
          52,
          18,
          11,
          i < archon.hp ? red : i >= 12 && i < 12 + archon.shield ? gold : muted,
        );
    }
    if (!outcome) return;
    const won = outcome === 'CLEARED';
    result.clear();
    plate(result, 0, 0, 620, 290);
    result
      .rect(18, 0, 590, 7, won ? teal : red)
      .text(outcome, 310, 39, { scale: 7, italic: true, align: 'center' })
      .text('RELICS ' + loot + '/3    DODGES ' + evades, 310, 116, {
        scale: 3,
        align: 'center',
        color: gold,
      })
      .text(
        'TIME ' + time.toFixed(1) + 'S   BEST ' + (best ? best.toFixed(1) + 'S' : '--'),
        310,
        158,
        { scale: 3, color: teal, align: 'center' },
      );
    plate(result, 132, 211, 356, 59, gold);
    result.button('restart', 132, 211, 356, 59, { label: 'R   PLAY AGAIN', color: ink, scale: 4 });
  };
}
