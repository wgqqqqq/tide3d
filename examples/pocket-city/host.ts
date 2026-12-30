import type { WebGLRenderer } from '@tide3d/three';
import type { NetworkStats } from '@tide3d/engine/kits';

import type { Workload } from './regions';
type Input = Workload & {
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
    observe: false | 'now' | 'async',
  ) => NetworkStats & { won: boolean; repairs: number; observation?: Promise<NetworkStats> },
) {
  const count =
    typeof URLSearchParams === 'undefined' || typeof location === 'undefined'
      ? 100
      : Number(new URLSearchParams(location.search).get('count'));
  let input: Input = host.initialCity ?? {
    closed: false,
    night: false,
    zoom: false,
    paused: false,
    reset: 0,
    kernel:
      typeof location !== 'undefined' &&
      typeof URLSearchParams !== 'undefined' &&
      new URLSearchParams(location.search).get('kernel') === '1',
    count: count === 10000 || count === 100000 ? count : 100,
  };
  // QuickJS performance.now follows the simulation clock. The native host
  // measures the whole step and encoding with Instant instead.
  const webWork: number[] = [];
  let tick = 0,
    last = NaN,
    elapsed = 0,
    sent = -Infinity,
    dirty = true,
    generation = 0,
    observationId = 0;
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
    const measureWeb =
      replay && !host.__tideViewPost && (input.count ?? 100) > 100 && steps && tick % 120 >= 20;
    const begin = measureWeb ? performance.now() : 0;
    const observe = dirty || !!replay?.capture || (!replay && ms - sent >= 250);
    const next = draw(
      { ...input, reset: Number(generation !== input.reset) },
      steps,
      width / height,
      observe && (host.__tideViewPost || host.nsh || !renderer.isTideRenderer ? 'now' : 'async'),
    );
    if (measureWeb) webWork.push(Math.round((performance.now() - begin) * 1000));
    tick = next.tick;
    generation = input.reset;
    if (observe) {
      const { observation, ...values } = next;
      const state = {
        ...values,
        ...input,
        ...((input.count ?? 100) > 100
          ? {
              transferBytes: renderer.info.tide?.transferBytes,
              regionInstances: renderer.info.tide?.regionInstances,
              retainedScene: renderer.info.tide?.retainedScene,
              retainedTracking: renderer.info.tide?.retainedTracking,
              retainedChecks: renderer.info.tide?.retainedChecks,
              calls: renderer.info.render.calls,
            }
          : {}),
        width,
        height,
        capture: replay?.capture,
        intervals: replay?.intervals,
        workUs: replay?.capture && webWork.length ? webWork.splice(0) : undefined,
      };
      const post = host.__tideViewPost ?? host.nsh?.postMessage;
      if (post) post(JSON.stringify(state));
      else if (window.parent && window.parent !== window) {
        const id = ++observationId;
        if (observation)
          void observation.then((stats) => {
            if (observationId === id)
              window.parent.postMessage({ city: { ...state, ...stats } }, location.origin);
          });
        else window.parent.postMessage({ city: state }, location.origin);
      }
      sent = ms;
      dirty = false;
    }
  });
}
