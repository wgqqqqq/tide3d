import type { WebGLRenderer } from '@tide3d/three';
import type { NetworkStats } from '@tide3d/engine';

type Input = {
  closed: boolean;
  night: boolean;
  zoom: boolean;
  paused: boolean;
  reset: number;
  trial?: boolean;
};
type Trial = (
  tick: number,
  ms: number,
  s: Input,
) => { steps: number; capture?: string; intervals?: number[] };
const host = globalThis as typeof globalThis & {
  __tideViewInput?: (s: string) => void;
  __tideViewPost?: (s: string) => void;
  __cityTrial?: Trial;
  initialCity?: Input;
  nsh?: { postMessage: (s: string) => void };
};

export function connect(
  renderer: WebGLRenderer,
  draw: (
    input: Input,
    steps: number,
    aspect: number,
  ) => NetworkStats & { won: boolean; repairs: number },
) {
  let input = host.initialCity ?? {
    closed: false,
    night: false,
    zoom: false,
    paused: false,
    reset: 0,
  };
  let tick = 0,
    last = NaN,
    elapsed = 0,
    sent = -Infinity,
    dirty = true,
    generation = 0;
  let width = 0,
    height = 0;
  host.__tideViewInput = (raw) => {
    const next: Input = JSON.parse(raw);
    if (input.paused !== next.paused || input.reset !== next.reset) {
      last = NaN;
      elapsed = 0;
    }
    input = next;
    dirty = true;
  };
  renderer.setAnimationLoop((ms) => {
    const w = Math.round(innerWidth * devicePixelRatio),
      h = Math.round(innerHeight * devicePixelRatio);
    if (w < 1 || h < 1) return;
    if (w !== width || h !== height) {
      width = w;
      height = h;
      renderer.setSize(w, h, false);
      dirty = true;
    }
    // Treat a suspended frame clock as a discontinuity in this interactive demo.
    const dt =
      Number.isFinite(last) && ms - last < 1000 ? Math.min(125, Math.max(0, ms - last)) : 0;
    last = ms;
    const replay = input.trial ? host.__cityTrial?.(tick, ms, input) : undefined;
    if (!replay) {
      if (input.paused && !dirty) return;
      if (!input.paused) elapsed += dt * 0.06;
    }
    const steps = replay?.steps ?? Math.floor(elapsed);
    if (!replay) elapsed -= steps;
    const next = draw(
      { ...input, reset: Number(generation !== input.reset) },
      steps,
      width / height,
    );
    tick = next.tick;
    generation = input.reset;
    if (dirty || replay?.capture || (!replay && ms - sent >= 250)) {
      const state = {
        ...next,
        ...input,
        width,
        height,
        capture: replay?.capture,
        intervals: replay?.intervals,
      };
      const post = host.__tideViewPost ?? host.nsh?.postMessage;
      if (post) post(JSON.stringify(state));
      else if (window.parent && window.parent !== window)
        window.parent.postMessage({ city: state }, location.origin);
      sent = ms;
      dirty = false;
    }
  });
}
