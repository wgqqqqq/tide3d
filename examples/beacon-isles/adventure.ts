import {
  GamePanel,
  type Game,
  type Level,
  type NavGrid,
  type NPC,
  type StaticScatter,
} from '@tide3d/engine';
import type { Object3D } from '@tide3d/three';
import { campaign, expedition } from './campaign';
import { westCrew } from './harbor';

const ink = 0x102d42,
  sea = 0x1b4156,
  gold = 0xffcf53,
  mint = 0x83ead0,
  cream = 0xfff8db;
type Page = 'shop' | 'bag' | null;
export function adventure(
  game: Game,
  level: Level,
  grid: NavGrid,
  hero: Object3D,
  lan: NPC,
  scatter: StaticScatter,
  playing: () => boolean,
  save: () => void,
  say: (s: string, duration?: number) => void,
) {
  let page: Page = null,
    message = '';
  const enabled = () => playing() && !page;
  const rpg = campaign(level, enabled);
  const port = level.zone('harbor', hero, {
    center: [0, 0],
    radius: 4.5,
    exitRadius: 4.8,
    enabled,
  });
  const grove = level.zone('grove', hero, {
    center: [-15, 0],
    radius: 4.8,
    exitRadius: 5.3,
    enabled,
    onEnter() {
      if (rpg.current === 'grove') say('绯樱林起雾了，准备接战', 0.58);
    },
    onExit() {
      if (rpg.current === 'grove') say('小队已退至桥头，返回林中再战');
    },
  });
  const atPort = () => port.inside;
  const atGrove = () => grove.inside;
  // Existing v1 checkpoints may have the medal but no campaign record.
  const badge = () => rpg.advance('badge');
  if (lan.reward) badge();
  const crew = westCrew(level, hero);
  const party = expedition(
    level,
    grid,
    crew.models,
    enabled,
    () => rpg.complete('arm') && !rpg.complete('report'),
    atGrove,
    (hits, state) => {
      for (const hit of hits) crew.hit(hit.from, hit.to);
      game.audio.play(hits.some((hit) => hit.from === 'player') ? 'jump' : 'hit');
      if (state.status === 'won') {
        rpg.advance('grove');
        game.audio.play('win');
        say('雾灵退散！获得 6 金币');
      }
      save();
    },
  );
  const sheet = level.own(new GamePanel(740, 460));
  const bar = level.own(new GamePanel(304, 148));
  level.onLeave(game.ui.mount(sheet, { x: 0.273, y: 0.207, width: 0.454, height: 0.45 }));
  level.onLeave(game.ui.mount(bar, { x: 0.024, y: 0.168, width: 0.21, height: 0.163 }));
  function open(next: Page) {
    if (!playing() || !lan.reward) return;
    if (next === 'shop' && !atPort()) {
      say('回到风灯港才能交易');
      return;
    }
    page = next === page ? null : next;
    message = '';
    game.audio.play('switch');
  }
  level.onInput('shop', () => open('shop'));
  level.onInput('bag', () => open('bag'));
  level.onInput('cancel', () => {
    if (page) open(null);
  });
  function select(index: number) {
    if (!playing() || !page) return;
    let ok = false;
    if (page === 'shop') {
      if (index === 1) {
        ok = rpg.buy('staff');
        message = ok ? '已购入潮声杖，按 I 打开背包' : '已经拥有这件装备';
      } else if (index === 2) {
        // Reserve the price of the only weapon until the player owns it.
        ok = !!rpg.count('staff') && rpg.buy('spark');
        message = ok
          ? '已装入雷晶，战斗中可按 H 投掷'
          : rpg.count('staff')
            ? '金币不足'
            : '先买潮声杖，再补给雷晶';
      } else {
        ok = rpg.sell('spark');
        message = ok ? '售出雷晶，收回 1 金币' : '背包中没有雷晶';
      }
    } else if (index === 1) {
      ok = rpg.equip('staff');
      if (ok) rpg.advance('arm');
      message = ok
        ? '小队出发！按 X 关闭，向西过桥'
        : rpg.count('staff')
          ? '潮声杖已装备'
          : '先在港口商店购买潮声杖';
    } else if (index === 2) {
      ok = rpg.equip('crown');
      message = ok
        ? '绯樱冠已装备，技能威力 +2'
        : rpg.count('crown')
          ? '绯樱冠已装备'
          : '讨伐成功后回港报捷领取';
    } else {
      open(null);
      return;
    }
    if (ok) {
      save();
      game.audio.play('pickup');
    }
  }
  ['one', 'two', 'three'].forEach((id, i) => level.onInput(id, () => select(i + 1)));
  function attack(crystal = false) {
    if (!enabled() || rpg.current !== 'grove') return;
    if (!party.canAssist) {
      say('等小队在绯樱林接战');
      return;
    }
    const power = crystal ? (rpg.use('spark') ? 6 : 0) : rpg.cast('wave');
    if (power) party.assist(power);
    else say(crystal ? '雷晶用尽，可在港口补给' : '潮汐波正在冷却');
  }
  level.onInput('assist', () => attack());
  level.onInput('crystal', () => attack(true));

  let lastSheet = '',
    lastBar = '';
  function draw() {
    const shop = page === 'shop',
      coins = rpg.coins,
      sparks = rpg.count('spark');
    const show = playing() && !!lan.reward;
    const stamp = [show, page, coins, sparks, rpg.power, message].join('/');
    if (stamp !== lastSheet) {
      lastSheet = stamp;
      sheet.clear();
      if (show && page) {
        sheet
          .rect(0, 0, 740, 460, ink)
          .rect(0, 0, 740, 7, shop ? gold : mint)
          .text(shop ? '风灯港商店' : '旅行背包', 30, 25, { size: 40, color: cream })
          .text('金币  ' + coins, 594, 33, { size: 27, color: gold, align: 'right' })
          .button('cancel', 629, 22, 82, 52, {
            label: 'X',
            size: 25,
            background: sea,
            color: mint,
          });
        const rows = shop
          ? [
              ['潮声杖', '主手   解锁潮汐波', rpg.count('staff') ? '已拥有' : '买入  8 金'],
              ['雷晶  × ' + sparks, '消耗品   命中造成 6 伤害', '买入  2 金'],
              ['回收雷晶', '每次售出一枚', '卖出  1 金'],
            ]
          : [
              [
                '潮声杖',
                '主手   技能威力 +3',
                rpg.equipped('hand') ? '已装备' : rpg.count('staff') ? '装备' : '未获得',
              ],
              [
                '绯樱冠',
                '头部   技能威力 +2',
                rpg.equipped('head') ? '已装备' : rpg.count('crown') ? '装备' : '未获得',
              ],
              ['雷晶  × ' + sparks, '战斗中按 H 投掷', '返回'],
            ];
        rows.forEach(([name, desc, label], i) => {
          const y = 98 + i * 91;
          sheet
            .rect(27, y, 685, 80, sea)
            .rect(27, y, 6, 80, [mint, gold, 0xf58782][i])
            .text(name, 52, y + 19, { size: 30, color: cream })
            .text(desc, 229, y + 26, { size: 22, maxWidth: 268, color: mint })
            .button(['one', 'two', 'three'][i], 508, y + 10, 191, 60, {
              size: 24,
              color: ink,
              background: gold,
              label: i + 1 + '   ' + label,
            });
        });
        sheet.text(
          message ||
            (shop
              ? 'I   查看背包     /     X   离开商店'
              : '技能威力  ' + (6 + rpg.power) + '     /     X   关闭背包'),
          33,
          390,
          { size: 27, maxWidth: 670, color: mint },
        );
      }
    }
    const fight = party.snapshot();
    const [a, b] = fight.allies,
      [u, v] = fight.enemies;
    const combat = rpg.current === 'grove' && atGrove();
    const first = combat
      ? '礁  ' + a.hp + '    霄  ' + b.hp
      : '金币  ' + coins + '    雷晶  ' + sparks;
    const second = combat ? '紫雾  ' + u.hp + '     赤雾  ' + v.hp : '技能威力  +' + rpg.power;
    const key = [show, first, second, atPort(), combat].join('/');
    if (lastBar !== key) {
      lastBar = key;
      bar.clear();
      if (show)
        bar
          .rect(0, 0, 304, 148, ink)
          .text(first, 16, 10, { color: mint, size: 27, maxWidth: 277 })
          .text(second, 16, 50, { color: combat ? 0xff9689 : cream, size: 24, maxWidth: 277 })
          .button(combat ? 'crystal' : 'shop', 8, 89, 141, 50, {
            label: combat ? '雷晶 H' : '商店 B',
            size: 23,
            color: combat || atPort() ? gold : cream,
            background: sea,
          })
          .button('bag', 155, 89, 141, 50, {
            label: '背包 I',
            size: 23,
            color: mint,
            background: sea,
          });
    }
  }
  return {
    badge,
    get open() {
      return page !== null;
    },
    get battle() {
      return rpg.current === 'grove' && atGrove();
    },
    interact() {
      if (page) {
        open(null);
        return true;
      }
      if (rpg.current === 'report' && atPort()) {
        rpg.advance('report');
        rpg.equip('crown');
        save();
        game.audio.play('win');
        say('获得绯樱冠，已自动装备！');
        return true;
      }
      if (atGrove() && party.retry()) {
        save();
        return true;
      }
      return false;
    },
    light() {
      rpg.advance('light');
    },
    hint() {
      if (page)
        return page === 'shop'
          ? ['风灯港补给站', '1 买杖    2 买雷晶    3 卖雷晶', '背包  I', 'bag']
          : ['装备与道具', '1 装备潮声杖    2 装备绯樱冠', '关闭  X', 'cancel'];
      if (rpg.current === 'arm' && atPort())
        return rpg.count('staff')
          ? ['装备潮声杖', '打开背包，按 1 装备并召集队友', '背包  I', 'bag']
          : ['到港口商店购买武器', '巡港奖励 12 金币，按 B 打开商店', '商店  B', 'shop'];
      if (rpg.current === 'grove') {
        if (atGrove()) {
          if (party.status === 'lost')
            return ['小队撤退', '再试一次，等队友接战后按 F', '再战  E', 'interact'];
          const cd = Math.ceil(rpg.cooldown('wave') / 6) / 10;
          return [
            party.canAssist ? '礁与霄  /  合力驱散雾灵' : '小队正在接近雾灵',
            'F 潮汐波    H 雷晶 × ' + rpg.count('spark') + '    集火后自动转移目标',
            cd ? '冷却 ' + cd.toFixed(1) + ' 秒' : '潮汐波  F',
            'assist',
          ];
        }
        if (hero.position.x < 4 && Math.abs(hero.position.z) < 4)
          return ['和小队在绯樱林会合', '向左过桥，接战后按 F 施放潮汐波', '背包  I', 'bag'];
      }
      if (rpg.current === 'report') {
        if (atPort()) return ['向巡港队报捷', '平息雾灵，领取绯樱冠', '报捷  E', 'interact'];
        if (hero.position.x < 0)
          return ['返回风灯港', '向右过桥，回港按 E 领取绯樱冠', '背包  I', 'bag'];
      }
      return null;
    },
    completed: () => rpg.current === null,
    animate(t: number, delta: number) {
      crew.animate(t, enabled() ? delta : 0, !!rpg.equipped('hand'), !!rpg.equipped('head'));
      draw();
    },
    snapshot: () => ({
      message,
      grove: atGrove(),
      port: atPort(),
      page,
      quest: rpg.current,
      rpg: rpg.snapshot(),
      party: party.snapshot(),
      canAssist: party.canAssist,
      scatter: scatter.snapshot(),
    }),
  };
}
