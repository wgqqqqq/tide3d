import type { PortGuard } from './guard';
import { GamePanel, type Game, type Goals, type SessionPhase } from '@tide3d/engine';

const ink = 0x102d42,
  cream = 0xfff8db,
  gold = 0xffcf53,
  mint = 0x83ead0;
export function panels(game: Game<'audio' | 'ui'>, goals: Goals) {
  const title = new GamePanel(400, 100),
    tools = new GamePanel(476, 80),
    tip = new GamePanel(890, 106);
  game.ui.mount(title, { x: 0.024, y: 0.033, width: 0.26, height: 0.104 });
  game.ui.mount(tools, { x: 0.655, y: 0.033, width: 0.319, height: 0.086 });
  game.ui.mount(tip, { x: 0.21, y: 0.843, width: 0.58, height: 0.112 });
  const fight = new GamePanel(490, 94);
  game.ui.mount(fight, { x: 0.304, y: 0.033, width: 0.33, height: 0.1 });
  let previous = '';
  return (
    phase: SessionPhase,
    region: string,
    task: string,
    detail: string,
    cta: string,
    map: boolean,
    npc: PortGuard,
    actionId: string,
  ) => {
    const muted = game.audio.muted;
    const seals = goals.get('wind'),
      shells = goals.get('shells');
    const key = [
      npc.behavior.quest,
      npc.behavior.hp,
      npc.behavior.enemyHp,
      phase,
      region,
      task,
      detail,
      cta,
      actionId,
      map,
      muted,
      seals,
      shells,
    ].join('/');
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
    fight.clear();
    if (
      phase !== 'finished' &&
      (npc.behavior.quest === 'active' || npc.behavior.quest === 'failed')
    ) {
      fight
        .rect(0, 0, 490, 94, ink)
        .text('岚   ' + npc.behavior.hp + ' / ' + npc.behavior.maxHp, 18, 10, {
          size: 26,
          color: mint,
        })
        .text('寄居蟹   ' + npc.behavior.enemyHp + ' / ' + npc.behavior.maxEnemyHp, 472, 10, {
          size: 26,
          color: cream,
          align: 'right',
        })
        .rect(19, 58, 210, 15, 0x284d62)
        .rect(260, 58, 210, 15, 0x284d62);
      if (npc.behavior.hp)
        fight.rect(19, 58, Math.round((npc.behavior.hp / npc.behavior.maxHp!) * 210), 15, mint);
      if (npc.behavior.enemyHp)
        fight.rect(
          260,
          58,
          Math.round((npc.behavior.enemyHp / npc.behavior.maxEnemyHp!) * 210),
          15,
          0xff7369,
        );
    } else if (npc.behavior.reward) {
      fight
        .rect(100, 0, 290, 70, ink)
        .text('★   ' + npc.behavior.reward, 245, 14, { size: 30, color: gold, align: 'center' });
    }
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
      .button(actionId, 646, 12, 230, 82, { label: cta, background: gold, color: ink, size: 27 });
  };
}
