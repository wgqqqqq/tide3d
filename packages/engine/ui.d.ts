import type { Scene, Camera } from '@tide3d/three';
export interface LabelStyle {
  anchor?: 'top-left' | 'top-right' | 'bottom' | 'center';
  color?: number;
  /** Fraction of the meter that is full, in [0,1]. Omit to hide. */
  progress?: number;
}
export class GameUI {
  label(id: string, text: string, style?: LabelStyle): void;
  remove(id: string): void;
  clear(): void;
  snapshot(): Record<string, string>;
  /** @internal */
  overlay(scene: Scene, camera: Camera): () => void;
}
