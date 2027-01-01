// Shared fixed-step driver. The entry owns gameplay, streaming, panels, scene,
// camera, mesh bindings, and rendering on every host.
import * as T from '@tide3d/three';

const config = globalThis.__tideConfig;
const game = globalThis.__tideGame;
const now = globalThis.__native?.clock ?? (() => performance.now());
const renderer = (game.renderer = new T.WebGLRenderer({ antialias: false }));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFShadowMap;
renderer.setSize(640, 400);
if (!renderer.domElement.parentNode) document.body.appendChild(renderer.domElement);
const startup = globalThis.__tideEndSetup();
const checks = new Set(config.levelTicks);
let shadowTriangles;
if (checks.size && !renderer.isTideRenderer) {
  // r188 resets info before the shadow map, while Tide's triangle counter
  // describes the scene geometry submitted to the main view.
  const shadow = renderer.shadowMap.render.bind(renderer.shadowMap);
  renderer.shadowMap.render = (...args) => {
    const before = renderer.info.render.triangles;
    shadow(...args);
    shadowTriangles = renderer.info.render.triangles - before;
  };
}
const profile = {
  three: T.REVISION,
  frames: config.frames,
  width: renderer.domElement.width,
  height: renderer.domElement.height,
  stepMs: [],
  calls: [],
  triangles: [],
  checkpoints: [],
};
let next = 0,
  tick = 0,
  frames = 0;

// Count the actual mounted scene before the renderer performs its own culling.
// Sorting ignores asynchronous completion order, never missing materials or meshes.
function inventory() {
  const meshes = [],
    lights = [];
  let triangles = 0;
  game.scene.traverseVisible((object) => {
    if (object.isLight) {
      lights.push([
        object.type,
        object.color.getHex(),
        object.intensity,
        object.castShadow,
        object.shadow?.mapSize.x ?? 0,
      ]);
    }
    if (!object.isMesh) return;
    const g = object.geometry;
    const vertices = g.attributes.position.count;
    const elements = g.index?.count ?? vertices;
    const count = object.isInstancedMesh ? object.count : 1;
    triangles += (elements / 3) * count;
    const materials = [object.material]
      .flat()
      .map((m) => [
        m.isMeshBasicMaterial ? 'basic' : m.isMeshStandardMaterial ? 'standard' : m.type,
        m.color?.getHex(),
        m.roughness ?? null,
        m.metalness ?? null,
        m.map?.image?.width ?? 0,
        m.normalMap?.image?.width ?? 0,
        m.vertexColors,
      ]);
    meshes.push(
      JSON.stringify([
        vertices,
        elements,
        count,
        object.castShadow,
        object.receiveShadow,
        materials,
      ]),
    );
  });
  return { lights: lights.sort(), meshes: meshes.sort(), triangles };
}

function draw() {
  const start = now();
  const until = Math.min(config.ticks, tick + config.stepsPerFrame);
  while (tick < until) {
    const begin = next;
    tick++;
    while (next < config.events.length && config.events[next].tick === tick) next++;
    game.step(config.events.slice(begin, next));
  }
  profile.stepMs.push(now() - start);
  game.render(renderer);
  profile.calls.push(renderer.info.render.calls);
  profile.triangles.push(renderer.info.render.triangles);
  frames++;
  if (checks.has(tick)) {
    const { harbor } = game.levels.gameplay().components;
    profile.checkpoints.push({ frame: frames, tick, harbor, scene: inventory(), shadowTriangles });
  }
}
globalThis.__tideDraw = draw;
globalThis.__tideFinish = () => {
  if (tick !== config.ticks || next !== config.events.length || frames !== config.frames)
    throw Error('Incomplete harbor trial');
  const { harbor } = game.levels.gameplay().components;
  // Read back the actual save only after the last measured frame.
  const saveText = globalThis.__tideStorage.getItem(config.saveSlot);
  globalThis.__tideReplayProbe = { profile, harbor, saveText, diagnostics: game.diagnostics };
};
globalThis.__tideReady = Promise.all([...startup, renderer.ready]).then(() => {
  if (globalThis.__tideHost.native) {
    const frame = () => {
      draw();
      if (frames < config.frames) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
});
