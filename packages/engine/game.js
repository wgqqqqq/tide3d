import { Matrix4, TideRenderer } from '@tide3d/three';
import { Progress, copyState } from './progress.js';
import { SceneIdentity } from './identity.js';
import { Input, attachControls } from './controls.js';
import { FixedStepScheduler, cameraStep } from './scheduler.js';
import { disposeAll } from './resource.js';

// Native targets fill the whole surface, independent of the JS canvas size.
// Expand the short view axis in clip space and preserve the authored camera.
function present(game) {
  const { __tideHost: host, innerWidth: w, innerHeight: h } = globalThis;
  if (!(host?.native || host?.fullSurface) || !(w > 0 && h > 0)) return game.render();
  const { projectionMatrix: projection, projectionMatrixInverse: inverse } = game.camera;
  const aspect = projection.elements[5] / projection.elements[0];
  const scale = w / h / aspect;
  if (!(scale > 0) || Math.abs(scale - 1) < 1e-7) return game.render();
  const original = projection.clone(),
    originalInverse = inverse.clone();
  projection.premultiply(new Matrix4().makeScale(Math.min(1, 1 / scale), Math.min(1, scale), 1));
  inverse.copy(projection).invert();
  try {
    game.render();
  } finally {
    projection.copy(original);
    inverse.copy(originalInverse);
  }
}

// No catalog import. Only the factories supplied by the caller enter the bundle.
// Teardown order is independent of declaration order. Level scopes leave first.
const order = ['levels', 'models', 'physics', 'ui', 'hud', 'audio'];

const renderPasses = Symbol.for('tide3d.renderPasses');
const rangeProperties = ['roughness', 'metalness', 'opacity'];

export class Game {
  diagnostics = [];
  events = [];
  #identity = new SceneIdentity();
  #seen = new Set();
  #input = new Input(this);
  #scheduler;
  #systems = Object.create(null);
  #disposed = false;
  #disposing = false;
  #detach;
  #autoSize = false;
  #controls;
  #progress;
  #simulation;

  constructor({
    systems = [],
    scene,
    camera,
    gravity = -18,
    seed = globalThis.__tideSeed ?? 0,
    renderer,
    storage = globalThis.__tideStorage,
    saveKey,
    progress,
    touch = false,
    look = false,
    keys = {},
    panelInput = false,
  }) {
    if (!scene?.isScene || !camera?.isCamera)
      throw new TypeError('Expected a Three scene and camera');
    this.scene = scene;
    this.camera = camera;
    this.seed = seed;
    this.renderer = renderer;
    this.#controls = { touch, look, panelInput, keys: { ...keys } };

    if (!Array.isArray(systems)) throw TypeError('Expected a systems array');
    const selected = new Map();
    for (const system of systems) {
      const key = system?.key;
      if (!order.includes(key) || typeof system?.create !== 'function')
        throw TypeError('Expected a Game system from @tide3d/engine');
      if (selected.has(key)) throw Error('Duplicate Game system ' + key);
      selected.set(key, system);
    }
    if (panelInput && !selected.has('ui')) throw Error('Panel input requires the ui system');
    this.#progress = new Progress({ storage, saveKey, progress });
    const parts = this.#systems;
    this.#scheduler = new FixedStepScheduler({
      enqueue: (tick, events) => this.#input.enqueue(tick, events),
      consume: (tick) => this.#input.consume(tick),
      sync: () => parts.physics?.sync(),
      submit: (tick) => parts.physics?.submit(this.#host(), tick),
      ready: () => parts.levels?.ready(),
      dispatch: (batch) => parts.physics?.dispatch(batch, this.events),
    });
    const context = {
      game: this,
      identity: this.#identity,
      input: this.#input,
      scheduler: this.#scheduler,
      gravity,
      progress: this.#progress,
    };
    try {
      for (const name of order) {
        if (selected.has(name)) parts[name] = selected.get(name).create(context);
      }
    } catch (cause) {
      disposeAll([this], 'Game initialization and cleanup failed', cause);
    }
  }
  #live() {
    if (this.#disposed) throw Error('Game disposed');
  }
  #require(key) {
    this.#live();
    const system = this.#systems[key];
    if (!system)
      throw Error('TIDE_MISSING_SYSTEM: import ' + key + ' and include it in Game systems');
    return system;
  }
  get tick() {
    return this.#scheduler.tick;
  }
  get input() {
    return this.#input.api;
  }
  get physics() {
    return this.#require('physics').api;
  }
  get levels() {
    return this.#require('levels').api;
  }
  get assets() {
    return this.#require('levels').assets;
  }
  get actors() {
    return this.#require('levels').actors;
  }
  get models() {
    return this.#require('models').api;
  }
  get audio() {
    return this.#require('audio');
  }
  get hud() {
    return this.#require('hud');
  }
  get ui() {
    return this.#require('ui');
  }
  get progress() {
    return this.#progress.progress;
  }
  loadScene(layout, files) {
    return this.#require('models').loadScene(layout, files);
  }
  save(data) {
    this.#beforeCheckpoint('save');
    return this.#progress.save(data);
  }
  #beforeCheckpoint(operation) {
    // A transition owns a snapshot that could overwrite the incoming checkpoint.
    this.#live();
    if (this.#disposing || this.#systems.levels?.switching())
      throw Error('Call game.' + operation + '() outside a level transition');
  }
  load(snapshot) {
    this.#beforeCheckpoint('load');
    return this.#progress.load(snapshot);
  }
  loadOr(initial) {
    this.#beforeCheckpoint('loadOr');
    return this.#progress.loadOr(initial);
  }
  restart(initial) {
    this.#beforeCheckpoint('restart');
    return this.#progress.restart(initial);
  }

  find(id) {
    return this.levels.find(id);
  }
  query(tag) {
    return this.levels.query(tag);
  }

  #host() {
    if (!this.#simulation) {
      if (!globalThis.__tideHost?.createSimulation)
        throw new Error('TIDE_MISSING_SIMULATION: use a Tide3D host with createSimulation()');
      this.#simulation = globalThis.__tideHost.createSimulation();
    }
    return this.#simulation;
  }

  #queryScene() {
    this.#live();
    this.#systems.physics?.sync();
    return this.#identity.read(this.scene, this.tick, this.#host());
  }

  worldPosition(object, target) {
    return this.#queryScene().position(this.#identity.get(object), target);
  }

  worldPositions(objects) {
    const query = this.#queryScene();
    return objects.map((object) => query.position(this.#identity.get(object)));
  }

  id(value) {
    return this.#identity.id(value);
  }

  diagnose(code, objectId, evidence, suggestion, materialId) {
    const signature = [code, objectId, materialId, evidence.property].join(':');
    if (this.#seen.has(signature)) return;
    this.#seen.add(signature);
    const issue = { code, severity: 'error', tick: this.tick, objectId, evidence, suggestion };
    if (materialId !== undefined) issue.materialId = materialId;
    this.diagnostics.push(issue);
  }

  onTick(callback) {
    return this.#scheduler.onTick(callback);
  }
  afterPhysics(callback) {
    return this.#scheduler.afterPhysics(callback);
  }
  [cameraStep](callback) {
    return this.#scheduler[cameraStep](callback);
  }
  afterStep(callback) {
    return this.#scheduler.afterStep(callback);
  }
  advance(seconds, events) {
    return this.#scheduler.advance(seconds, events);
  }
  step(events) {
    this.#scheduler.step(events);
  }

  start() {
    this.#live();
    if (this.#disposing) throw Error('Game disposing');
    const first = this.#scheduler.start();
    if (this.#disposed) return this;
    if (first) this.#materials();
    if (globalThis.__tideAgent) {
      globalThis.__tideGame = this;
      return this;
    }
    if (this.#detach) return this;
    try {
      this.#beginPresentation();
    } catch (cause) {
      disposeAll([{ dispose: () => this.stop() }], 'Presentation start and rollback failed', cause);
    }
    return this;
  }

  #beginPresentation() {
    this.#systems.audio?.start();
    if (!this.renderer) {
      this.renderer = new TideRenderer({ antialias: true });
      this.#autoSize = true;
      try {
        this.renderer.shadowMap.enabled = true;
        document.body.appendChild(this.renderer.domElement);
      } catch (cause) {
        const renderer = this.renderer;
        this.renderer = undefined;
        this.#autoSize = false;
        disposeAll([renderer], 'Renderer setup and cleanup failed', cause);
      }
    }
    const host = globalThis.__tideHost;
    const renderer = this.renderer;
    const cleanup = [];
    this.#detach = () => disposeAll(cleanup.reverse(), 'Presentation detach failed');
    const detachControls = attachControls(this, this.#controls, this.#input);
    cleanup.push({ dispose: detachControls });
    if (host) {
      host.game = true;
      cleanup.push({
        dispose: () => {
          host.game = false;
        },
      });
    }
    if (this.#autoSize) {
      const resize = () => {
        const { innerWidth: w, innerHeight: h } = globalThis;
        const p = this.camera.projectionMatrix.elements;
        const aspect = p[5] / p[0];
        if (host?.fullSurface) {
          this.renderer.setPixelRatio(globalThis.devicePixelRatio || 1);
          this.renderer.setSize(w, h);
        } else if (host?.native) this.renderer.setSize(w, h);
        else {
          // Projection and aspect arithmetic can put an integral size a few ulps below it.
          const minimum = w > 0 && h > 0 ? 1 : 0;
          const fit = (limit, pixels) =>
            Math.floor(Math.min(limit, Math.max(minimum, pixels * (1 + 4 * Number.EPSILON))));
          this.renderer.setSize(fit(w, h * aspect), fit(h, w / aspect));
        }
        this.renderer.domElement.style.margin = 'auto';
      };
      resize();
      globalThis.addEventListener?.('resize', resize);
      cleanup.push({ dispose: () => globalThis.removeEventListener?.('resize', resize) });
    }
    cleanup.push({ dispose: () => renderer.setAnimationLoop(null) });
    const active = this.#detach;
    let previous;
    renderer.setAnimationLoop((time) => {
      if (active !== this.#detach) return;
      this.advance(previous === undefined ? 0 : Math.max(0, (time - previous) / 1000));
      previous = time;
      if (active === this.#detach) present(this);
    });
  }

  stop() {
    this.#scheduler.reset();
    const detach = this.#detach;
    this.#detach = undefined;
    disposeAll(
      [{ dispose: () => detach?.() }, { dispose: () => this.#systems.audio?.stop() }],
      'Game stop failed',
    );
  }
  dispose() {
    if (this.#disposed || this.#disposing) return;
    if (this.#systems.levels?.switching()) throw Error('Cannot dispose during a level transition');
    this.#disposing = true;
    const cleanup = [{ dispose: () => this.stop() }, this.#scheduler];
    for (const key of order) if (this.#systems[key]) cleanup.push(this.#systems[key]);
    cleanup.push(this.#input, this.#identity);
    // A level cleanup can perform the first scene query and allocate the host.
    cleanup.push({ dispose: () => this.#simulation?.free?.() });
    if (this.#autoSize) {
      const renderer = this.renderer;
      cleanup.push({ dispose: () => renderer.domElement?.remove?.() }, renderer);
    }
    try {
      disposeAll(cleanup, 'Game cleanup failed');
    } finally {
      if (globalThis.__tideGame === this) delete globalThis.__tideGame;
      this.#simulation = this.postProcess = this.renderer = undefined;
      for (const key of order) delete this.#systems[key];
      this.#disposed = true;
      this.#disposing = false;
    }
  }

  #materials(renderOnly = false) {
    const invalid = [];
    const report = (material, object, property, value) => {
      const safe = Number.isFinite(value) ? Math.max(0, Math.min(value, 1)) : 1;
      this.diagnose(
        'MAT_RANGE',
        this.id(object),
        {
          property,
          value: Number.isFinite(value) ? value : String(value),
          min: 0,
          max: 1,
          preview: safe,
        },
        'Set ' + property + ' to a finite number in [0, 1].',
        this.id(material),
      );
      invalid.push({ material, property, value, safe });
    };
    if (renderOnly && this.#identity.preflight(this.scene, report)) return { invalid };

    // Snapshots need the ordered entries. Older hosts, custom traversal and
    // incomplete transform trees use this same public walk when rendering.
    const entries = new Map();
    const check = (material, object) => {
      if (entries.has(material)) return;
      entries.set(material, this.id(material));
      for (let i = 0; i < rangeProperties.length; i++) {
        const property = rangeProperties[i];
        const value = material[property];
        if (value === undefined || (Number.isFinite(value) && value >= 0 && value <= 1)) continue;
        report(material, object, property, value);
      }
    };
    this.#identity.visitMaterials(this.scene, check);
    return { entries, invalid };
  }

  render(renderer = this.renderer, { diagnostic = false, phases } = {}) {
    this.#live();
    if (!renderer) throw new Error('Headless games need an explicit renderer for screenshots');
    this.#systems.physics?.sync();
    const detail = this.#systems.levels?.api.detail;
    if (detail?.size) detail.update(this.camera);
    const before = phases?.now();
    const { invalid } = this.#materials(true);
    const checked = phases?.now();
    if (invalid.length && !diagnostic) throw new Error('MAT_RANGE: inspect game.diagnostics');
    // A pass may reserve a final overlay scene. ColorGrade deliberately
    // captures UI with the world, while Bloom resolves it after the blur.
    const pass = renderer === this.renderer && this.postProcess?.enabled ? this.postProcess : null;
    const uiRoot = pass ? (pass.overlayRoot ?? this.scene) : (renderer.overlayRoot ?? this.scene);
    const overlay = this.#systems.hud?.overlay(uiRoot, this.camera);
    let detachUI, attached, drawn;
    try {
      for (const entry of invalid) entry.material[entry.property] = entry.safe;
      detachUI = this.#systems.ui?.overlay(uiRoot, this.camera);
      attached = phases?.now();
      if (pass && renderer[renderPasses]) renderer[renderPasses](pass, this.scene, this.camera);
      else if (pass) pass.render(renderer, this.scene, this.camera);
      else renderer.render(this.scene, this.camera);
    } finally {
      drawn = phases?.now();
      detachUI?.();
      overlay?.removeFromParent();
      for (const entry of invalid) entry.material[entry.property] = entry.value;
      if (phases) {
        phases.materialMs = checked - before;
        phases.overlayMs = attached - checked + (phases.now() - drawn);
        phases.renderMs = drawn - attached;
      }
    }
  }

  snapshot() {
    const query = this.#queryScene();
    const { entries } = this.#materials();
    const levels = this.#systems.levels?.api;
    const registered = levels?.objectIndex();
    const scene = [],
      materials = [];
    for (const [m, id] of entries) {
      materials.push({
        id,
        name: m.name,
        type: m.type,
        color: m.color?.getHex(),
        roughness: m.roughness,
        metalness: m.metalness,
        opacity: m.opacity,
      });
    }
    this.scene.traverse((object) => {
      const id = this.id(object);
      const item = {
        id,
        name: object.name,
        type: object.type,
        parent: object === this.scene ? null : this.id(object.parent),
        position: object.position.toArray(),
        worldPosition: query.position(id).toArray(),
        effectiveVisible: query.visible(id),
        visible: object.visible,
      };
      const binding = registered?.get(object);
      if (binding) Object.assign(item, binding);
      if (object.material)
        item.material = Array.isArray(object.material)
          ? object.material.map((m) => this.id(m))
          : this.id(object.material);
      const body = this.#systems.physics?.describe(object);
      if (body) item.body = body;
      scene.push(item);
    });
    return {
      tick: this.tick,
      seed: this.seed,
      scene,
      materials,
      hud: this.#systems.hud?.snapshot() ?? {},
      ui: this.#systems.ui?.snapshot() ?? {},
      level: levels?.current,
      ...levels?.gameplay(),
      detail: levels?.detail?.size ? levels.detail.snapshot() : undefined,
      ...(this.progress && { progress: copyState(this.progress.snapshot()) }),
      sceneSync: query.sceneSync,
      events: this.events.map((e) => ({ ...e })),
      diagnostics: this.diagnostics.map((d) => ({ ...d, evidence: { ...d.evidence } })),
      bridge: this.#systems.physics?.api.bridge ?? { calls: 0, bytes: 0 },
    };
  }
}
