import type { Game } from '@tide3d/engine';
import type { Group, DirectionalLight } from '@tide3d/three';

export interface Reading {
  x: number;
  lit: boolean;
  cells: number;
  uses: number;
}
/** Ready-to-play art for a 16:10 viewport. No movement, game rules or storage. */
export declare function relay(): {
  game: Game;
  player: Group;
  deck: Group;
  wall: Group;
  stop: Group;
  /** Existing light, inside a group, mounted after fill. */
  sun: DirectionalLight;
  fill: DirectionalLight;
  /** Refreshes the lamp, HUD and scene.userData.trial. Never moves the player. */
  show(s: Reading): void;
};
