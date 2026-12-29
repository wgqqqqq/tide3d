import { GamePanel, type Level } from '@tide3d/engine';
const ink = 0x11243c,
  teal = 0x52f8dd,
  gold = 0xffbe43,
  red = 0xff6d53;
export function hud(level: Level) {
  const status = new GamePanel(1200, 104);
  level.mount(status, { x: 0.032, y: 0.045, width: 0.936, height: 0.13 });
  const actions = new GamePanel(1200, 80);
  actions
    .rect(0, 18, 339, 54, ink)
    .text('WASD / LEFT DRAG', 18, 36, { scale: 3 })
    .button('interact', 355, 18, 186, 54, {
      label: 'CAM RESET',
      scale: 3,
      background: ink,
      color: teal,
    })
    .button('jump', 751, 0, 223, 78, {
      label: 'SPACE JUMP',
      scale: 3,
      background: ink,
      color: teal,
    })
    .button('attack', 990, 0, 210, 78, {
      label: 'F  FIRE',
      scale: 4,
      background: gold,
      color: ink,
      hold: true,
    });
  level.mount(actions, { x: 0.032, y: 0.852, width: 0.936, height: 0.1 });
  const result = new GamePanel(600, 252);
  level.mount(result, { x: 0.273, y: 0.29, width: 0.454, height: 0.305 });
  let last = '';
  return (hp: number, kills: number, goal: string, outcome: string, time: number, best: number) => {
    const key = [hp, kills, goal, outcome].join();
    if (key === last) return;
    last = key;
    status
      .clear()
      .rect(0, 0, 282, 86, ink)
      .rect(0, 0, 8, 86, teal)
      .text('SKYBREAK', 26, 14, { scale: 5, italic: true })
      .rect(913, 0, 287, 64, ink)
      .text('DRONES', 933, 19, { scale: 4, color: gold })
      .text(kills + '/3', 1179, 19, { scale: 4, align: 'right' })
      .rect(366, 0, 468, 51, ink)
      .text(goal, 600, 15, { scale: 3, align: 'center', color: teal })
      .button('restart', 1088, 74, 112, 30, {
        label: 'R RETRY',
        scale: 2,
        background: ink,
        color: 0xffffff,
      });
    for (let i = 0; i < 5; i++)
      status.rect(26 + i * 48, 60, 43, 11, i < hp ? (hp < 3 ? red : teal) : 0x37516c);
    if (outcome) {
      result
        .clear()
        .rect(0, 0, 600, 252, ink)
        .rect(0, 0, 600, 8, outcome === 'CLEARED' ? teal : red)
        .text(outcome, 300, 44, { scale: 7, align: 'center' })
        .text(
          'TIME ' + time.toFixed(1) + 'S   BEST ' + (best ? best.toFixed(1) + 'S' : '--'),
          300,
          114,
          { scale: 3, align: 'center', color: teal },
        )
        .button('restart', 123, 166, 354, 60, {
          label: 'R  PLAY AGAIN',
          scale: 4,
          background: gold,
          color: ink,
        });
    }
  };
}
