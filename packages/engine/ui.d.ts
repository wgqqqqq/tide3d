import type { Scene, Camera } from '@tide3d/three';
export interface LabelStyle {
  anchor?: 'top-left' | 'top-right' | 'bottom' | 'center';
  color?: number;
  /** Fraction of the meter that is full, in [0,1]. Omit to hide. */
  progress?: number;
}
export class GameUI {
  dispose(): void;
  /** Register a host-wide TTF/OTF before painting panel text. Reusing the bytes is idempotent. */
  registerFont(bytes: Uint8Array): Promise<void>;
  /** Display a caller-owned panel on every frame. The returned function detaches it. */
  mount(panel: GamePanel, placement?: PanelPlacement): () => void;
  /** Current normalized hit and draw bounds. Anchored panels have no bounds before the first overlay. */
  bounds(panel: GamePanel): PanelBounds | undefined;
  /** Test normalized viewport coordinates. Later mounts receive input first. */
  hit(u: number, v: number): string | null;
  label(id: string, text: string, style?: LabelStyle): void;
  remove(id: string): void;
  clear(): void;
  snapshot(): Record<string, string>;
  /** @internal */
  overlay(scene: Scene, camera: Camera): (() => void) | undefined;
}
export interface PanelTextStyle {
  color?: number;
  /** Optional host font size in pixels, including CJK where installed. Replaces pixel scale. */
  size?: number;
  /** Limit a single line to this many panel pixels. */
  maxWidth?: number;
  /** Horizontal alignment. The y coordinate is always the top of the line. */
  align?: 'left' | 'center' | 'right';
  /** Integer size of a dot in the built-in 5 by 7 font. */
  scale?: number;
  /** Bitmap letter spacing in panel pixels. Defaults to scale. */
  gap?: number;
  italic?: boolean;
}
export interface PanelButtonStyle extends Omit<PanelTextStyle, 'align' | 'maxWidth'> {
  /** Keep this action down until the same pointer releases or is cancelled. */
  hold?: boolean;
  /** Omit to use custom artwork or an invisible hit region. */
  label?: string;
  background?: number;
}
export interface PanelImage {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}
export interface PanelBounds {
  /** Position and size in fractions of the viewport, from the top left. */
  x: number;
  y: number;
  width: number;
  height: number;
}
export type PanelPlacement =
  | PanelBounds
  | {
      /** Scale uniformly, aligned within the inset rectangle. */
      anchor:
        | 'top-left'
        | 'top'
        | 'top-right'
        | 'left'
        | 'center'
        | 'right'
        | 'bottom-left'
        | 'bottom'
        | 'bottom-right';
      /** Fraction of viewport width in (0, 1]. Reduced to fit if necessary. */
      width: number;
      /** Space reserved on each edge in fractions of the shorter viewport dimension. */
      margin?: number | Partial<Record<'left' | 'right' | 'top' | 'bottom', number>>;
    };
/** Retained RGBA panel. All drawing and hit coordinates use local pixels from the top left. */
export class GamePanel {
  constructor(width: number, height: number);
  readonly width: number;
  readonly height: number;
  clear(): this;
  /** Copy straight-alpha RGBA8 pixels one to one. Pixels beyond the panel are clipped. */
  image(image: PanelImage, x: number, y: number): this;
  rect(x: number, y: number, width: number, height: number, color: number): this;
  text(value: string, x: number, y: number, style?: PanelTextStyle): this;
  /** Registers a local hit region. Later regions take priority. */
  button(
    action: string,
    x: number,
    y: number,
    width: number,
    height: number,
    style?: PanelButtonStyle,
  ): this;
  hit(x: number, y: number): string | null;
  /** Normalized coordinates in the same viewport used for overlay. */
  hitViewport(u: number, v: number, bounds?: PanelBounds): string | null;
  /** Attach before rendering. Run the returned cleanup after rendering. */
  overlay(scene: Scene, camera: Camera, bounds?: PanelBounds): () => void;
  dispose(): void;
}
