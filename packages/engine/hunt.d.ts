import type { Object3D } from '@tide3d/three';
import type { NPCBehavior, NPCContext } from './npc.js';

export type HuntEvent =
  | { type: 'accept' | 'retry' | 'victory' | 'defeat' | 'reward' }
  | { type: 'attack'; hit: number; counter: number; assist: number };

export interface HuntQuest extends NPCBehavior {
  readonly kind: 'hunt';
  readonly quest: 'available' | 'active' | 'failed' | 'ready' | 'completed';
  readonly hp: number;
  readonly maxHp: number;
  readonly maxEnemyHp: number;
  readonly enemyHp: number;
  readonly reward: string | null;
  assist(player: Object3D): boolean;
}

/** An optional encounter policy. Rendering, item grants and sound remain caller-owned. */
export function huntQuest(options: {
  title: string;
  enemy: Object3D;
  reward: string;
  combat?: {
    hp?: number;
    damage?: number;
    cooldown?: number;
    enemyHp?: number;
    enemyDamage?: number;
    enemyCooldown?: number;
    range?: number;
    assistDamage?: number;
    assistRange?: number;
  };
  onEvent?: (event: HuntEvent) => void;
  /** Called on victory and on restore. The application decides how to show the enemy. */
  onDefeated?: (defeated: boolean) => void;
}): (actor: NPCContext) => HuntQuest;
