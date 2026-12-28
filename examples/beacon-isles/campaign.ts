import type { Level, NavGrid, SquadHit, SquadSnapshot } from '@tide3d/engine';
import type { Object3D } from '@tide3d/three';
import { origin } from './world';

export function campaign(level: Level, enabled: () => boolean) {
  return level.rpg(
    'keeper',
    {
      items: {
        staff: { name: '潮声杖', slot: 'hand', price: 8, power: 3 },
        spark: { name: '雷晶', price: 2 },
        crown: { name: '绯樱冠', slot: 'head', power: 2 },
      },
      skills: { wave: { name: '潮汐波', requires: 'staff', power: 6, cooldown: 1.6 } },
      quests: [
        { id: 'badge', title: '夺回星章', reward: { coins: 12 } },
        { id: 'arm', title: '装备潮声杖' },
        { id: 'grove', title: '平息雾灵', reward: { coins: 6 } },
        { id: 'report', title: '回港报捷', reward: { items: { crown: 1 } } },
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
  return level.party('west', {
    grid,
    origin,
    enabled,
    deploy,
    engage,
    onHits,
    allies: [
      {
        id: 'reef',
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
        object: models.sky,
        hp: 17,
        damage: 2,
        range: 3.2,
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
