import { GamePanel, type Game, type SessionPhase } from '@tide3d/engine';

const ink = 0x102d42,
  cream = 0xfff8db,
  gold = 0xffcf53,
  mint = 0x83ead0;
export function panels(game: Game) {
  const title = new GamePanel(400, 100),
    tools = new GamePanel(476, 80),
    tip = new GamePanel(890, 106);
  game.ui.mount(title, { x: 0.024, y: 0.033, width: 0.26, height: 0.104 });
  game.ui.mount(tools, { x: 0.655, y: 0.033, width: 0.319, height: 0.086 });
  game.ui.mount(tip, { x: 0.21, y: 0.843, width: 0.58, height: 0.112 });
  let previous = '';
  return (
    phase: SessionPhase,
    region: string,
    task: string,
    detail: string,
    cta: string,
    map: boolean,
  ) => {
    const muted = game.audio.muted;
    const seals = game.quests.get('wind'),
      shells = game.quests.get('shells');
    const key = [phase, region, task, detail, cta, map, muted, seals, shells].join('/');
    if (key === previous) return;
    previous = key;
    title
      .clear()
      .rect(0, 0, 400, 100, ink)
      .rect(0, 0, 8, 100, mint)
      .text(region, 28, 11, { size: 35, color: cream })
      .text('BEACON ISLES', 29, 65, { scale: 2, color: mint })
      .text('风印  ' + seals + '/2', 375, 15, { align: 'right', size: 27, color: gold })
      .text('海贝  ' + shells + '/3', 375, 55, { align: 'right', size: 25, color: cream });
    tools.clear();
    const action = phase === 'playing' ? '暂停 P' : phase === 'paused' ? '继续 P' : '重开 R';
    for (const [i, label] of [
      map ? '近景 Q' : '地图 Q',
      muted ? '开音 M' : '静音 M',
      action,
    ].entries())
      tools.button(
        ['map', 'sound', phase === 'playing' || phase === 'paused' ? 'pause' : 'restart'][i],
        i * 162,
        0,
        151,
        80,
        { label, color: cream, background: ink, size: 26 },
      );
    tip
      .clear()
      .rect(0, 0, 890, 106, ink)
      .rect(0, 0, 8, 106, gold)
      .text(task, 30, 12, { size: 34, color: cream, maxWidth: 599 })
      .text(detail, 31, 61, { size: 24, color: mint, maxWidth: 602 })
      .button('interact', 646, 12, 230, 82, { label: cta, background: gold, color: ink, size: 27 });
  };
}
