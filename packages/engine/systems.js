// Static imports remain shakeable even when several systems share one entry.
// The core receives only the selected factories. Nothing registers on import.
import { Actors, GameAssets } from './gameplay.js';
import { Levels } from './levels.js';
import { physicsReady, levelTransition } from './lifecycle.js';
import { Models } from './models.js';
import { loadScene } from './scene-asset.js';
import { PhysicsBridge } from './physics.js';
import { GameAudio } from './audio.js';
import { GameUI } from './ui.js';
import { Hud } from './hud.js';
import { hz } from './scheduler.js';
import { disposeAll } from './resource.js';

export const physics = /* @__PURE__ */ Object.freeze({
  key: 'physics',
  create: ({ game, identity, gravity }) =>
    new PhysicsBridge({
      identity,
      gravity,
      hz,
      tick: () => game.tick,
      diagnose: (...args) => game.diagnose(...args),
    }),
});
export const levels = /* @__PURE__ */ Object.freeze({
  key: 'levels',
  create({ game, progress, identity }) {
    const api = new Levels(game, progress, identity);
    const actors = new Actors(game);
    const assets = new GameAssets();
    return {
      api,
      actors,
      assets,
      ready: () => api[physicsReady](),
      switching: () => api[levelTransition],
      dispose: () => disposeAll([api, actors, assets], 'Level services cleanup failed'),
    };
  },
});
export const models = /* @__PURE__ */ Object.freeze({
  key: 'models',
  create({ scheduler }) {
    const api = new Models((sample) => scheduler.onAnimation(({ delta }) => sample(delta)));
    return {
      api,
      loadScene: (layout, files) => loadScene(api, layout, files),
      dispose: () => api.dispose(),
    };
  },
});
export const audio = /* @__PURE__ */ Object.freeze({
  key: 'audio',
  create: ({ game }) => new GameAudio(game.camera),
});
export const hud = /* @__PURE__ */ Object.freeze({
  key: 'hud',
  create: () => new Hud(),
});
export const ui = /* @__PURE__ */ Object.freeze({
  key: 'ui',
  create: ({ input }) => new GameUI((mount) => input.unmount(mount)),
});
