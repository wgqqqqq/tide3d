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
export interface PanelTextStyle {
  color?: number;
  /** Integer size of a dot in the built-in 5 by 7 font. */
  scale?: number;
  /** Extra space between letters, in panel pixels. */
  gap?: number;
  italic?: boolean;
}
export interface PanelBounds {
  /** Position and size in fractions of the viewport, from the top left. */
  x: number;
  y: number;
  width: number;
  height: number;
}
/** Retained RGBA panel. All drawing and hit coordinates use local pixels from the top left. */
export class GamePanel {
  constructor(width: number, height: number);
  readonly width: number;
  readonly height: number;
  clear(): this;
  rect(x: number, y: number, width: number, height: number, color: number): this;
  text(value: string, x: number, y: number, style?: PanelTextStyle): this;
  /** Registers a local hit region. Later regions take priority. */
  button(action: string, x: number, y: number, width: number, height: number): this;
  hit(x: number, y: number): string | null;
  /** Attach before rendering. Run the returned cleanup after rendering. */
  overlay(scene: Scene, camera: Camera, bounds?: PanelBounds): () => void;
  dispose(): void;
}
