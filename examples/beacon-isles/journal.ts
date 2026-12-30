import { GamePanel, type Game, type Level } from '@tide3d/engine';
import type { RPG } from '@tide3d/engine/kits';
const ink = 0x102d42,
  cream = 0xfff8db,
  mint = 0x83ead0,
  gold = 0xffcf53,
  sea = 0x1b4156;
export type Page = 'bag' | 'shop' | 'skills' | 'choice';
export const spells = { wave: '潮汐波', surge: '叠浪', nova: '裂潮', rush: '飞沫' };
export const talents = ['surge', 'nova', 'rush'] as const;
export const equippedSpell = (rpg: RPG) =>
  rpg.learned('rush')
    ? 'rush'
    : rpg.learned('nova')
      ? 'nova'
      : rpg.learned('surge')
        ? 'surge'
        : 'wave';

export function journal(game: Game<'ui'>, level: Level, rpg: RPG) {
  const sheet = level.own(new GamePanel(780, 476));
  level.onLeave(game.ui.mount(sheet, { x: 0.253, y: 0.196, width: 0.494, height: 0.48 }));
  let previous = '';
  return (page: Page | null, message: string) => {
    const key = [page, message, rpg.coins, rpg.xp, rpg.power, rpg.points, rpg.count('spark')].join(
      '/',
    );
    if (key === previous) return;
    previous = key;
    sheet.clear();
    if (!page) return;
    const title = { shop: '风灯港商店', bag: '旅行背包', skills: '潮声技能树', choice: '风暴来信' }[
      page
    ];
    const equip = (slot: string, id: string) =>
      rpg.equipped(slot) ? '已装备' : rpg.count(id) ? '装备' : '未获得';
    const skill = (i: number) =>
      rpg.learned(talents[i])
        ? '已领悟'
        : i && !rpg.learned('surge')
          ? '未解锁'
          : rpg.points
            ? '领悟'
            : '缺点数';
    const rows = {
      shop: [
        ['潮声杖', '主手   解锁潮汐波', rpg.count('staff') ? '已拥有' : '买入  8 金'],
        ['雷晶  × ' + rpg.count('spark'), '消耗品   命中造成 6 伤害', '买入  2 金'],
        ['回收雷晶', '每次售出一枚', '卖出  1 金'],
      ],
      bag: [
        ['潮声杖', '主手   技能威力 +3', equip('hand', 'staff')],
        ['绯樱冠', '头部   技能威力 +2', equip('head', 'crown')],
        ['潮心戒', '指环   技能威力 +2', equip('ring', 'ring')],
      ],
      skills: [
        ['叠浪', '起点   威力 10  /  1.4 秒', skill(0)],
        ['└  裂潮', '重击   威力 16  /  1.5 秒', skill(1)],
        ['└  飞沫', '速射   威力 8    /  0.7 秒', skill(2)],
      ],
      choice: [
        ['讨伐雷鸟', '东岛合击    奖励雷羽披风', '出征'],
        ['护送幼鸟', '结伴回港    奖励风铃', '救援'],
        ['准备行装', '回到港口按 E 再做决定', '稍后'],
      ],
    }[page];
    const detail =
      page === 'skills'
        ? '等级 ' + rpg.level + '   /   ' + rpg.points + ' 技能点'
        : page === 'choice'
          ? '只能选择一条路线'
          : '金币  ' + rpg.coins;
    const back = rpg.equipped('back');
    const footer = {
      shop: 'I   查看背包     /     X   离开商店',
      bag:
        (back ? '背饰   ' + (back === 'plume' ? '雷羽披风' : '风铃') : 'K   查看技能树') +
        '     /     装备加成 +' +
        rpg.power,
      skills: '先学叠浪，再选一个分支。每次消耗 1 点，F 施放。',
      choice: '两条航线皆可点灯，选择后将自动存档。',
    }[page];
    sheet
      .rect(0, 0, 780, 476, ink)
      .rect(0, 0, 780, 8, page === 'choice' || page === 'shop' ? gold : mint)
      .text(title, 30, 27, { size: 40, color: cream })
      .text(detail, 640, 36, { size: 26, color: gold, align: 'right' })
      .button('cancel', 668, 23, 82, 52, { label: 'X', size: 25, background: sea, color: mint });
    rows.forEach(([name, desc, label], i) => {
      const y = 100 + i * 93;
      sheet
        .rect(27, y, 726, 81, sea)
        .rect(27, y, 6, 81, [mint, gold, 0xf58782][i])
        .text(name, 52, y + 22, { size: 29, color: cream, maxWidth: 168 })
        .text(desc, 232, y + 27, { size: 23, maxWidth: 292, color: mint })
        .button(['one', 'two', 'three'][i], 543, y + 10, 196, 61, {
          size: 24,
          color: ink,
          background: gold,
          label: i + 1 + '   ' + label,
        });
    });
    sheet.text(message || footer, 33, 404, { size: 26, maxWidth: 701, color: mint });
  };
}
