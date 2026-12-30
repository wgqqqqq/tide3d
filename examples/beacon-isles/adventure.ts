import type { PortGuard } from './guard';
import { GamePanel, type Game, type Level, type NavGrid } from '@tide3d/engine';
import { addClock } from '@tide3d/engine/kits';
import type { Object3D } from '@tide3d/three';
import { campaign, expedition } from './campaign';
import { eastIsland } from './east';
import { journal, spells, talents, equippedSpell, type Page } from './journal';
import type { scenery } from './art';
import { westCrew } from './harbor';

const ink = 0x102d42,
  sea = 0x1b4156,
  gold = 0xffcf53,
  mint = 0x83ead0,
  cream = 0xfff8db;

export function adventure(
  game: Game<'audio' | 'ui'>,
  level: Level,
  grid: NavGrid,
  hero: Object3D,
  lan: PortGuard,
  view: ReturnType<typeof scenery>,
  playing: () => boolean,
  save: () => void,
  say: (s: string, duration?: number) => void,
) {
  let page: Page | null = null,
    message = '';
  const enabled = () => playing() && !page;
  const rpg = campaign(level, enabled);
  const clock = addClock(level, 'isles', { hour: 11, daySeconds: 240, enabled });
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
  if (lan.behavior.reward) badge();
  if (rpg.complete('grove')) rpg.loot('grove');
  const crew = westCrew(level, hero);
  const party = expedition(
    level,
    grid,
    crew.models,
    enabled,
    () => rpg.complete('arm') && !rpg.complete('report'),
    atGrove,
    (hits, state) => {
      for (const hit of hits) crew.hit(hit.from, hit.to, hit.heal);
      game.audio.play(hits.some((hit) => hit.from === 'player') ? 'jump' : 'hit');
      if (state.status === 'won') {
        rpg.advance('grove');
        rpg.loot('grove');
        game.audio.play('win');
        say('升至 2 级！获得潮心戒和 6 金币');
      }
      save();
    },
  );
  const east = eastIsland(game, level, grid, hero, rpg, clock, enabled, save, say);
  const drawSheet = journal(game, level, rpg);
  const bar = level.own(new GamePanel(340, 218));
  level.onLeave(game.ui.mount(bar, { x: 0.024, y: 0.159, width: 0.224, height: 0.23 }));
  function open(next: Page | null) {
    if (!playing() || !lan.behavior.reward) return;
    if (next === 'shop' && !atPort()) {
      say('回到风灯港才能交易');
      return;
    }
    page = next === page ? null : next;
    message = '';
    game.audio.play('switch');
  }
  level.onInput('skills', () => open('skills'));
  level.onInput('shop', () => open('shop'));
  level.onInput('bag', () => open('bag'));
  level.onInput('cancel', () => {
    if (page) open(null);
  });
  function select(index: number) {
    if (!playing() || !page) return;
    let ok = false;
    if (page === 'choice') {
      if (index === 3) {
        open(null);
        return;
      }
      if (east.choose(index === 1 ? 'hunt' : 'rescue')) open(null);
      return;
    } else if (page === 'skills') {
      const id = talents[index - 1];
      ok = rpg.learn(id);
      message = ok
        ? '已领悟' + spells[id] + '，按 F 施放'
        : rpg.learned(id)
          ? '已领悟此技能'
          : index > 1 && !rpg.learned('surge')
            ? '需要先学会叠浪'
            : '没有可用的技能点';
    } else if (page === 'shop') {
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
      ok = rpg.equip('ring');
      message = ok
        ? '潮心戒已装备，技能威力 +2'
        : rpg.count('ring')
          ? '潮心戒已装备'
          : '雾灵被击败后掉落';
    }
    if (ok) {
      save();
      game.audio.play('pickup');
    }
  }
  ['one', 'two', 'three'].forEach((id, i) => level.onInput(id, () => select(i + 1)));
  function attack(crystal = false) {
    if (!enabled() || (rpg.current !== 'grove' && !east.hunting())) return;
    const active = east.hunting() ? east.battle : party;
    if (!active.canAssist) {
      say(east.hunting() ? '等磨坊守卫接近雷鸟' : '等小队在绯樱林接战');
      return;
    }
    const power = crystal ? (rpg.use('spark') ? 6 : 0) : rpg.cast(equippedSpell(rpg));
    if (power) active.assist(power);
    else say(crystal ? '雷晶用尽，可在港口补给' : '技能正在冷却');
  }
  level.onInput('assist', () => attack());
  level.onInput('crystal', () => attack(true));

  let lastBar = '';
  function draw() {
    const show = playing() && !!lan.behavior.reward;
    drawSheet(show ? page : null, message);
    const west = rpg.current === 'grove' && atGrove();
    const boss = east.near && east.hunting();
    const combat = west || boss;
    const state = (boss ? east.battle : party).snapshot();
    const [a, b] = state.allies,
      [u, v] = state.enemies;
    const clockText =
      String(Math.floor(clock.hour)).padStart(2, '0') +
      ' 时  ' +
      (clock.weather === 'storm' ? '风暴' : '晴');
    const head = west
      ? '守卫 礁 ' + a.hp + '    治疗 霄 ' + b.hp
      : boss
        ? '弓手 凌 ' + a.hp + '     雷鸟 ' + u.hp
        : '等级 ' + rpg.level + '     经验 ' + rpg.xp;
    const info = west
      ? '仇恨 ' + a.threat + '    有效治疗 +' + b.healing
      : boss
        ? '威力 +' + rpg.power + '     雷晶 × ' + rpg.count('spark')
        : '金币 ' + rpg.coins + '   技能点 ' + rpg.points;
    const detail = west
      ? '紫雾 ' + u.hp + '     赤雾 ' + v.hp
      : clockText + '     ' + spells[equippedSpell(rpg)];
    const key = [show, head, info, detail, atPort(), combat].join('/');
    if (key === lastBar) return;
    lastBar = key;
    bar.clear();
    if (!show) return;
    bar
      .rect(0, 0, 340, 218, ink)
      .rect(0, 0, 6, 218, mint)
      .text(head, 18, 12, { color: cream, size: 28, maxWidth: 304 })
      .text(info, 18, 61, { color: mint, size: 25, maxWidth: 302 })
      .text(detail, 18, 102, { color: combat ? 0xff9b94 : gold, size: 24, maxWidth: 302 });
    const labels = [combat ? '雷晶 H' : '商店 B', '背包 I', '技能 K'];
    [combat ? 'crystal' : 'shop', 'bag', 'skills'].forEach((id, i) =>
      bar.button(id, 12 + 108 * i, 151, 102, 55, {
        label: labels[i],
        size: 22,
        color: i === 2 && rpg.points ? gold : cream,
        background: sea,
      }),
    );
  }
  function skillHint() {
    const id = equippedSpell(rpg),
      cd = Math.ceil(rpg.cooldown(id) / 6) / 10;
    return cd ? '冷却 ' + cd.toFixed(1) + ' 秒' : spells[id] + '  F';
  }
  return {
    badge,
    clock,
    get committed() {
      return east.active() && !!east.route();
    },
    ending: () =>
      east.route() === 'hunt'
        ? '雷羽守卫 · 点亮北岬'
        : east.route() === 'rescue'
          ? '归巢之友 · 点亮北岬'
          : '小队任务完成',
    get open() {
      return page !== null;
    },
    get battle() {
      return (rpg.current === 'grove' && atGrove()) || (east.active() && east.near);
    },
    interact() {
      if (page) {
        open(null);
        return true;
      }
      if (east.interact()) return true;
      if (east.active() && !east.route() && atPort()) {
        open('choice');
        return true;
      }
      if (rpg.current === 'report' && atPort()) {
        rpg.advance('report');
        rpg.equip('crown');
        save();
        game.audio.play('win');
        open('choice');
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
      clock.advanceTo(21);
    },
    hint() {
      if (page === 'choice')
        return ['绯樱冠已装备 · 东岛求援', '风暴逼近磨坊，选定一条路线', '稍后  X', 'cancel'];
      if (page === 'skills')
        return [
          '技能树  /  ' + spells[equippedSpell(rpg)],
          '1 叠浪    2 裂潮    3 飞沫',
          '关闭  X',
          'cancel',
        ];
      if (page)
        return page === 'shop'
          ? ['风灯港补给站', '1 买杖    2 买雷晶    3 卖雷晶', '背包  I', 'bag']
          : ['装备与道具', '1 潮声杖    2 绯樱冠    3 潮心戒', '关闭  X', 'cancel'];
      if (rpg.current === 'arm' && atPort())
        return rpg.count('staff')
          ? ['装备潮声杖', '打开背包，按 1 装备并召集队友', '背包  I', 'bag']
          : ['到港口商店购买武器', '巡港奖励 12 金币，按 B 打开商店', '商店  B', 'shop'];
      if (rpg.current === 'grove') {
        if (atGrove()) {
          if (party.status === 'lost')
            return ['小队撤退', '再试一次，等队友接战后按 F', '再战  E', 'interact'];

          return [
            party.canAssist ? '礁与霄  /  合力驱散雾灵' : '小队正在接近雾灵',
            'F 技能    H 雷晶 × ' + rpg.count('spark') + '    集火后自动转移目标',
            skillHint(),
            'assist',
          ];
        }
        if (hero.position.x < 4 && Math.abs(hero.position.z) < 4)
          return ['和小队在绯樱林会合', '向左过桥，接战后按 F 施放潮汐波', '背包  I', 'bag'];
      }
      if (rpg.current === 'report') {
        if (atPort())
          return ['向巡港队报捷', 'I 装备潮心戒    K 学习技能    E 报捷', '报捷  E', 'interact'];
        if (hero.position.x < 0)
          return ['获得潮心戒，回港报捷', '按 I 再按 3 装备指环，向右返回风灯港', '背包  I', 'bag'];
      }
      if (east.active()) {
        if (!east.route() && atPort())
          return ['风暴来信', '前往东岛讨伐雷鸟或护送幼鸟', '选择  E', 'interact'];
        if (east.hunting() && east.near) {
          if (east.battle.status === 'lost')
            return ['弓手凌已撤退', '按 E 重试，接战后连续施法', '再战  E', 'interact'];
          return [
            '讨伐雷鸟 · 守住磨坊',
            '弓手凌牵制敌人，按 F 施放' + spells[equippedSpell(rpg)],
            skillHint(),
            'assist',
          ];
        }
        if (east.rescue() && east.status !== 'idle') {
          return [
            east.status === 'waiting' ? '幼鸟在等你' : '护送金色幼鸟回港',
            '沿木桥向左走，保持在幼鸟身边',
            '背包  I',
            'bag',
          ];
        }
        if (east.rescue() && east.near)
          return ['把幼鸟带回港口', '走近磨坊旁的金色幼鸟，按 E 出发', '护送  E', 'interact'];
        if (east.route())
          return [
            east.hunting() ? '讨伐雷鸟' : '营救金色幼鸟',
            '按 K 学习技能，沿木桥向右前往磨坊',
            '技能  K',
            'skills',
          ];
      }
      return null;
    },
    completed: () => rpg.current === null,
    animate(t: number, delta: number) {
      crew.animate(t, enabled() ? delta : 0, !!rpg.equipped('hand'), !!rpg.equipped('head'));
      east.animate(t, delta);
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
      ...east.snapshot(),
      clock: clock.snapshot(),
      weather: view.atmosphere.snapshot(),
      scatter: view.scatter.snapshot(),
    }),
  };
}
