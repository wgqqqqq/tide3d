import type { Object3D } from '@tide3d/three';
import { addNPC, type Level, type NavGrid, type NPCEvent } from '@tide3d/engine';
import { huntQuest, type HuntEvent } from '@tide3d/engine/kits';
import { origin } from './world';

export function portGuard(
  level: Level,
  grid: NavGrid,
  model: Object3D,
  crab: Object3D,
  enabled: () => boolean,
  onEvent: (event: NPCEvent | HuntEvent) => void,
) {
  model.position.set(-2, 0, 1);
  return addNPC(level, 'lan', model, {
    name: '岚',
    grid,
    origin,
    speed: 2.8,
    radius: 3.6,
    patrol: [
      [-3, 1],
      [-2, 1],
      [-2, 2],
      [-2, 1],
    ],
    dialogue: ['寄居蟹抢走了港口的星章！', '我顶住它的钳子，你按 F 帮我。'],
    behavior: huntQuest({
      title: '夺回星章',
      enemy: crab,
      reward: '巡港星章',
      onEvent,
      onDefeated: (dead) => {
        crab.visible = !dead;
      },
      combat: {
        hp: 6,
        damage: 2,
        cooldown: 0.8,
        range: 1.4,
        enemyHp: 16,
        enemyDamage: 1,
        enemyCooldown: 1,
        assistDamage: 3,
        assistRange: 4.6,
      },
    }),
    enabled,
    onEvent,
  });
}

export type PortGuard = ReturnType<typeof portGuard>;
