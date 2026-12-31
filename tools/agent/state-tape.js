// Diagnostic bundle only, loaded after seed.js and before the game entry.
// Replay visual changes on the same initialized objects. No scheduler, input,
// physics, saved game or gameplay state is restored. The scene graph, resource
// bindings, geometry and non-panel textures must stay fixed between steps.
// Supports one Game with GamePanel overlays, automatic TRS, standard material
// and light fields below, and versioned instance attributes. Changing labels,
// HUD, shaders, render callbacks, post-process settings and LOD are out of scope.
import { GamePanel, GameUI } from '@tide3d/engine';

const config = globalThis.__tideConfig;
if (config?.stateTape) {
  const playing = config.stateTape !== 'record';
  const ui = observePanels(playing);
  globalThis.__tideStateTape = (game) => stateTape(game, ui, playing);
}

function stateTape(game, ui, playing) {
  const now = globalThis.__native?.clock ?? (() => performance.now());
  const start = now();
  // Channel deltas alone cannot detect a constant that is wrong from tick 0.
  // Keep these values out of B's payload and off all timed paths.
  const snapshot = config.verifySteps && !playing ? [] : undefined;
  const scene = channelsFor(game, snapshot);
  const initial = [1, game.seed, scene.layout, ui.initial()];
  const tape = playing ? JSON.parse(config.stateTape) : { initial, frames: [] };
  const { frames } = tape;
  if (playing) {
    if (JSON.stringify(tape.initial) !== JSON.stringify(initial) || frames.length < config.ticks)
      throw Error('State tape does not match the initialized scene or requested length');
    // Decode dense buffers before frame 1. Applying each patch to its live
    // object, including copying buffers and setting dirty flags, stays timed.
    for (const [changes, panels] of frames) {
      for (const row of changes) {
        const channel = scene.channels[row[0]];
        if (channel.decode) row[1] = channel.decode(row[1]);
      }
      for (const op of panels) if (op[0] === 'paint' || op[0] === 'repaint') decodePixels(op);
    }
  }
  const decodeMs = playing ? now() - start : 0;
  let current = 0;
  return {
    playing,
    capture(tick) {
      if (playing || tick !== ++current || game.tick !== tick)
        throw Error('Unexpected capture tick');
      scene.check();
      const changes = [];
      for (const channel of scene.channels) channel.capture(changes);
      frames.push([changes, ui.capture()]);
    },
    apply(tick) {
      if (!playing || tick !== ++current) throw Error('Unexpected playback tick');
      const [changes, panels] = frames[tick - 1];
      for (const [id, value] of changes) scene.channels[id].write(value);
      for (const op of panels) ui.apply(game, op);
    },
    finish() {
      if (current !== config.ticks) throw Error('Incomplete state tape');
      const stats = {
        frames: current,
        decodeMs,
        changes: 0,
        paints: 0,
        repaints: 0,
        mounts: 0,
        unmounts: 0,
      };
      for (let i = 0; i < current; i++) {
        const [changes, panels] = frames[i];
        stats.changes += changes.length;
        for (const [name] of panels) stats[name + 's']++;
      }
      if (snapshot) stats.snapshot = snapshot;
      if (!playing) stats.data = JSON.stringify(tape);
      return stats;
    },
  };
}

// Channel IDs follow traversal order, including invisible nodes, then the
// external camera. Shared materials have a single set of channels. Reading
// local TRS avoids exposing tracked Matrix4.elements or baking world matrices.
function channelsFor(game, snapshot) {
  const channels = [],
    nodes = [],
    layout = [];
  const materials = new Map();
  function scalar(target, key) {
    const id = channels.length;
    let old = target[key];
    if (typeof old !== 'number' && typeof old !== 'boolean') return;
    snapshot?.push([id, old]);
    channels.push({
      capture(changes) {
        const value = target[key];
        if (value !== old) changes.push([id, (old = value)]);
      },
      write(value) {
        target[key] = value;
      },
    });
  }
  function vector(target) {
    if (!target) return;
    const id = channels.length;
    let old = target.toArray();
    snapshot?.push([id, old]);
    const scratch = [];
    channels.push({
      capture(changes) {
        target.toArray(scratch);
        for (let i = 0; i < scratch.length; i++) {
          if (scratch[i] !== old[i]) {
            changes.push([id, (old = scratch.slice())]);
            return;
          }
        }
      },
      write(value) {
        target.fromArray(value);
      },
    });
  }
  function instances(mesh, attribute) {
    if (!attribute) return;
    const id = channels.length;
    let old = attribute.version;
    let previousCount = mesh.count;
    snapshot?.push([id, [old, Array.from(attribute.array.subarray(0, mesh.count * attribute.itemSize))]]);
    channels.push({
      capture(changes) {
        // Inactive slots may have been populated on an earlier version.
        const growing = mesh.count > previousCount;
        previousCount = mesh.count;
        if (!growing && old === attribute.version) return;
        const end = mesh.count * attribute.itemSize;
        changes.push([id, [attribute.version, Array.from(attribute.array.subarray(0, end))]]);
        old = attribute.version;
      },
      decode([version, values]) {
        return [version, new attribute.array.constructor(values)];
      },
      write([version, values]) {
        attribute.array.set(values);
        attribute.version = version;
      },
    });
  }
  function material(m) {
    if (!materials.has(m)) {
      materials.set(m, materials.size);
      vector(m.color);
      vector(m.emissive);
      for (const key of [
        'emissiveIntensity',
        'roughness',
        'metalness',
        'opacity',
        'visible',
        'transparent',
        'depthWrite',
        'alphaTest',
      ])
        scalar(m, key);
    }
    return materials.get(m);
  }
  function visit(node) {
    const { geometry, material: binding, instanceMatrix, instanceColor } = node;
    const list = !binding ? [] : Array.isArray(binding) ? binding.slice() : [binding];
    nodes.push({ node, parent: node.parent, geometry, list, instanceMatrix, instanceColor });
    if (!node.matrixAutoUpdate || node.pivot)
      throw Error('State tape requires automatic local TRS');
    vector(node.position);
    vector(node.quaternion);
    vector(node.scale);
    scalar(node.layers, 'mask');
    for (const key of ['visible', 'castShadow', 'receiveShadow', 'renderOrder']) scalar(node, key);
    if (node.isCamera) {
      vector(node.projectionMatrix);
      vector(node.projectionMatrixInverse);
      scalar(node, 'near');
      scalar(node, 'far');
    }
    if (node.isLight) {
      vector(node.color);
      vector(node.groundColor);
      for (const key of ['intensity', 'distance', 'decay', 'angle', 'penumbra']) scalar(node, key);
    }
    if (node.isInstancedMesh) {
      scalar(node, 'count');
      instances(node, instanceMatrix);
      instances(node, instanceColor);
    }
    layout.push([
      node.type,
      node.children.length,
      geometry?.type,
      list.map(material),
      channels.length,
    ]);
  }
  game.scene.traverse(visit);
  const external = !nodes.some((entry) => entry.node === game.camera);
  if (external) visit(game.camera);
  function check() {
    let index = 0;
    function verify(node) {
      const entry = nodes[index++];
      const current = node.material;
      const list = !current ? [] : Array.isArray(current) ? current : [current];
      if (
        entry?.node !== node ||
        entry.parent !== node.parent ||
        entry.geometry !== node.geometry ||
        entry.instanceMatrix !== node.instanceMatrix ||
        entry.instanceColor !== node.instanceColor ||
        !node.matrixAutoUpdate ||
        node.pivot ||
        list.length !== entry.list.length ||
        list.some((m, i) => m !== entry.list[i])
      )
        throw Error('State tape requires fixed topology and resource bindings');
    }
    game.scene.traverse(verify);
    if (external) verify(game.camera);
    if (index !== nodes.length) throw Error('Missing state tape node');
  }
  return { channels, layout, check };
}

// The panel bitmap is private until the normal overlay call publishes the
// plane to the scene. Observe that publication only while recording. Retain
// neither the plane nor any camera-relative matrix in the tape. The player
// uses the original GameUI and GamePanel.image(), including upload decisions.
function observePanels(playing) {
  const panels = [],
    initial = [];
  const original = GameUI.prototype.mount;
  let pending = [],
    frame,
    started = false;
  GameUI.prototype.mount = function (panel, options) {
    const detach = original.call(this, panel, options);
    const id = panels.length;
    panels.push({ panel, detach });
    const args = [panel.width, panel.height, options && JSON.parse(JSON.stringify(options))];
    if (started) pending.push(['mount', id, ...args]);
    else initial.push(args);
    return () => {
      if (!panels[id]) return;
      if (!started) throw Error('State tape requires stable panels during initialization');
      pending.push(['unmount', id]);
      panels[id] = null;
      detach();
    };
  };
  if (!playing) {
    // Preserve the cost of GamePanel's same-pixel test, even for repaints
    // which do not increment the texture version or issue an upload.
    const painted = new WeakSet();
    for (const name of ['clear', 'image', 'rect', 'text']) {
      const paint = GamePanel.prototype[name];
      GamePanel.prototype[name] = function (...args) {
        painted.add(this);
        return paint.apply(this, args);
      };
    }
    const overlay = GamePanel.prototype.overlay;
    GamePanel.prototype.overlay = function (scene, ...args) {
      const detach = overlay.call(this, scene, ...args);
      const id = panels.findIndex((entry) => entry?.panel === this);
      if (id < 0 || !frame) throw Error('Unexpected panel outside recorded tick');
      const entry = panels[id];
      const map = scene.children.at(-1).material.map;
      if (entry.version !== map.version) {
        const words = new Uint32Array(map.image.data.buffer);
        const patch = encodePixels(words, entry.previous, this.width);
        if (patch) frame.push(['paint', id, ...patch]);
        entry.previous = words.slice();
        entry.version = map.version;
      } else if (painted.has(this)) {
        // Mark dirty via the public API, keeping the current pixel unchanged.
        frame.push(['repaint', id, 1, 0, 1, [1, entry.previous[0]]]);
      }
      painted.delete(this);
      return detach;
    };
  }
  return {
    initial() {
      started = true;
      if (playing) GameUI.prototype.mount = original;
      return initial;
    },
    capture() {
      frame = pending;
      pending = [];
      return frame;
    },
    apply(game, [name, id, a, b, c]) {
      if (name === 'mount') {
        const panel = new GamePanel(a, b);
        panels[id] = { panel, detach: game.ui.mount(panel, c ?? undefined) };
      } else if (name === 'unmount') {
        panels[id].detach();
        panels[id].panel.dispose();
        panels[id] = null;
      } else if (name === 'paint' || name === 'repaint') {
        panels[id].panel.image(a, 0, b);
      } else throw Error('Unknown panel operation');
    },
  };
}

// Run-length encode only the rows intersecting the changed area. The first
// draw supplies a full image, even if setup painted part of the same panel.
function encodePixels(words, previous, width) {
  let first = 0,
    end = words.length;
  if (previous) {
    while (first < end && previous[first] === words[first]) first++;
    if (first === end) return null;
    while (previous[end - 1] === words[end - 1]) end--;
  }
  const row = Math.floor(first / width);
  const limit = Math.ceil(end / width) * width;
  const runs = [];
  for (let i = row * width; i < limit; ) {
    const from = i,
      word = words[i++];
    while (i < limit && words[i] === word) i++;
    runs.push(i - from, word);
  }
  return [width, row, limit / width - row, runs];
}

function decodePixels(op) {
  const [, , width, , height, runs] = op;
  const words = new Uint32Array(width * height);
  let offset = 0;
  for (let i = 0; i < runs.length; i += 2) {
    words.fill(runs[i + 1], offset, offset + runs[i]);
    offset += runs[i];
  }
  if (offset !== words.length) throw Error('Invalid panel patch');
  op[2] = { width, height, data: new Uint8Array(words.buffer) };
  op.length = 4;
}
