import type { Level, NavGrid } from '@tide3d/engine';
import { addRPG, addParty, type SquadHit, type SquadSnapshot } from '@tide3d/engine/kits';
import type { Object3D } from '@tide3d/three';
import { origin } from './world';

export function campaign(level: Level, enabled: () => boolean) {
  return addRPG(level,
    'keeper',
    {
      levels: [100, 200],
      drops: { grove: { xp: 100, items: { ring: 1 } } },
      items: {
        ring: { name: '潮心戒', slot: 'ring', power: 2 },
        plume: { name: '雷羽披风', slot: 'back', power: 4 },
        bell: { name: '风铃', slot: 'back', power: 2 },
        staff: { name: '潮声杖', slot: 'hand', price: 8, power: 3 },
        spark: { name: '雷晶', price: 2, sellPrice: 1 },
        crown: { name: '绯樱冠', slot: 'head', power: 2 },
      },
      skills: {
        wave: { name: '潮汐波', requires: 'staff', power: 6, cooldown: 1.6 },
        surge: { name: '叠浪', requires: 'staff', power: 10, cooldown: 1.4, prerequisite: 'wave' },
        nova: { name: '裂潮', requires: 'staff', power: 16, cooldown: 1.5, prerequisite: 'surge' },
        rush: { name: '飞沫', requires: 'staff', power: 8, cooldown: 0.7, prerequisite: 'surge' },
      },
      quests: [
        { id: 'badge', title: '夺回星章', reward: { coins: 12 } },
        { id: 'arm', title: '装备潮声杖' },
        { id: 'grove', title: '平息雾灵', reward: { coins: 6 } },
        { id: 'report', title: '回港报捷', reward: { xp: 100, items: { crown: 1 } } },
        {
          id: 'east',
          title: '风暴来信',
          choices: {
            hunt: { title: '讨伐雷鸟', reward: { coins: 8, xp: 100, items: { plume: 1 } } },
            rescue: { title: '护送幼鸟', reward: { coins: 5, xp: 100, items: { bell: 1 } } },
          },
        },
        { id: 'light', title: '点亮灯塔', reward: { coins: 10 } },
      ],
    },
    { enabled },
  );
}

export function expedition(
  level: Level,
  grid: NavGrid,
  models: Record<'reef' | 'sky' | 'violet' | 'ember', Object3D>,
  enabled: () => boolean,
  deploy: () => boolean,
  engage: () => boolean,
  onHits: (hits: SquadHit[], state: SquadSnapshot) => void,
) {
  return addParty(level, 'west', {
    grid,
    origin,
    enabled,
    deploy,
    engage,
    onHits,
    allies: [
      {
        id: 'reef',
        role: 'tank',
        threatMultiplier: 4,
        object: models.reef,
        hp: 21,
        damage: 2,
        range: 1.5,
        cooldown: 0.65,
        rally: [-12, -1],
        speed: 5,
      },
      {
        id: 'sky',
        role: 'healer',
        heal: 3,
        object: models.sky,
        hp: 17,
        damage: 2,
        range: 3.35,
        cooldown: 0.8,
        rally: [-12, 1],
        speed: 5,
      },
    ],
    enemies: [
      { id: 'violet', object: models.violet, hp: 20, damage: 2, range: 2.1, cooldown: 1 },
      { id: 'ember', object: models.ember, hp: 24, damage: 2, range: 2.1, cooldown: 1 },
    ],
  });
}
