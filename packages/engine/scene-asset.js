import { sceneScope } from './lifecycle.js';
import { Group } from '@tide3d/three';
import { GameAssets } from './gameplay.js';
import { Resource, disposeAll } from './resource.js';

function check(ok, path, message) {
  if (!ok) throw new TypeError('TIDE_SCENE_ASSET ' + path + ' ' + message);
}
function name(value, path) {
  check(
    typeof value === 'string' && value.length && value.trim() === value,
    path,
    'expected an ID',
  );
  return value;
}
function xyz(value, path, min = -1e12) {
  check(
    Array.isArray(value) &&
      value.length === 3 &&
      value.every((n) => Number.isFinite(n) && n >= min && n <= 1e12),
    path,
    'expected three world components',
  );
  return [...value];
}
function readNodes(layout, files) {
  check(
    layout?.version === 1 && Array.isArray(layout.nodes),
    'layout',
    'expected v1 and a nodes array',
  );
  const seen = new Set();
  return layout.nodes.map((row, i) => {
    const id = name(row?.id, 'nodes[' + i + '].id');
    check(!seen.has(id), id, 'duplicate ID');
    seen.add(id);
    const {
      asset,
      node,
      tags = [],
      at = [0, 0, 0],
      rotation = [0, 0, 0],
      scale = [1, 1, 1],
      body,
    } = row;
    check(Array.isArray(tags), id + '.tags', 'expected an array');
    if (asset !== undefined) {
      name(asset, id + '.asset');
      check(Object.hasOwn(files, asset), id, 'missing file ' + asset);
    }
    if (node !== undefined) {
      name(node, id + '.node');
      check(asset !== undefined, id, 'node requires an asset');
    }
    let shape;
    if (body !== undefined) {
      check(
        body?.type === 'static' || body?.type === 'kinematic',
        id + '.body',
        'expected static or kinematic',
      );
      shape = { type: body.type, size: xyz(body.size, id + '.body.size', 1e-6) };
      if (body.collider === 'ramp') {
        check(
          body.type === 'static' && ['-x', '+x', '-z', '+z'].includes(body.uphill),
          id + '.body',
          'invalid ramp',
        );
        Object.assign(shape, { collider: 'ramp', uphill: body.uphill });
      } else
        check(
          (body.collider === undefined || body.collider === 'box') && body.uphill === undefined,
          id + '.body',
          'invalid box',
        );
    }
    return {
      id,
      asset,
      node,
      tags: tags.map((t) => name(t, id + '.tags')),
      at: xyz(at, id + '.at'),
      rotation: xyz(rotation, id + '.rotation'),
      scale: xyz(scale, id + '.scale', 1e-6),
      body: shape,
    };
  });
}

// A scene owns the imported resources. Its per-level copies own only nodes,
// transforms, IDs and bodies. Retirement waits until the last copy leaves.
export async function loadScene(models, layout, files = {}) {
  const nodes = readNodes(layout, files);
  const loaded = new Map(),
    cache = new GameAssets();
  // A decoder may deduplicate files. Each distinct imported model has one
  // owner; disposing the layout drops all its pins even on partial failure.
  const imports = new Map();
  const asset = new Resource(nodes, () => {
    const all = [cache, ...imports.values()];
    nodes.length = 0;
    imports.clear();
    loaded.clear();
    disposeAll(all, 'Scene resource cleanup failed');
  });
  try {
    for (const row of nodes) {
      if (row.asset === undefined) continue;
      const key = JSON.stringify([row.asset, row.node]);
      if (!loaded.has(row.asset)) {
        const model = await models.load(files[row.asset]);
        if (!imports.has(model)) imports.set(model, new Resource(model, (m) => m.dispose()));
        loaded.set(row.asset, model);
      }
      row.prefab = cache.prefab(key, () => {
        const root = loaded.get(row.asset).scene;
        const matches = row.node ? root.getObjectsByProperty('name', row.node) : [root];
        check(
          matches.length === 1,
          row.id,
          'expected exactly one node ' + (row.node ?? 'root') + ' in ' + row.asset,
        );
        return matches[0];
      });
    }
  } catch (error) {
    disposeAll([asset], 'Scene loading and cleanup failed', error);
  }
  return Object.freeze({
    get active() {
      return asset.active;
    },
    get assetCount() {
      return loaded.size;
    },
    get retired() {
      return asset.retired;
    },
    dispose() {
      asset.dispose();
    },
    spawn(level, onDispose) {
      check(!asset.retired, 'layout', 'cannot spawn a disposed scene');
      for (const row of nodes) check(!level.find(row.id), row.id, 'already registered');
      const scope = level[sceneScope]();
      const lease = asset.acquire();
      try {
        if (onDispose) scope.onLeave(onDispose);
        scope.onLeave(lease.dispose);
        return mount(scope, lease.value);
      } catch (error) {
        disposeAll([scope, lease], 'Scene mount and cleanup failed', error);
      }
    },
  });
}

function mount(scope, nodes) {
  const placed = new Map(),
    bodies = new Map(),
    dimensions = new Map();
  let release = scope.dispose;
  scope.onLeave(() => {
    release = undefined;
    placed.clear();
    bodies.clear();
    dimensions.clear();
  });
  for (const row of nodes) {
    const root = new Group();
    root.name = row.id;
    root.position.fromArray(row.at);
    root.rotation.set(...row.rotation);
    root.scale.fromArray(row.scale);
    scope.add(root);
    scope.register(row.id, root, row.tags);
    if (row.prefab) root.add(row.prefab.spawn(scope));
    if (row.body) {
      bodies.set(row.id, scope.body(root, row.body));
      dimensions.set(row.id, row.body.size);
    }
    placed.set(row.id, root);
  }
  return {
    get disposed() {
      return !release;
    },
    dispose() {
      release?.();
    },
    get(id) {
      check(placed.has(id), id, 'missing node or inactive level');
      return placed.get(id);
    },
    size(id) {
      check(dimensions.has(id), id, 'missing collider or inactive level');
      return [...dimensions.get(id)];
    },
    kinematic(id) {
      const body = bodies.get(id);
      check(body?.type === 'kinematic', id, 'expected a kinematic platform');
      return body;
    },
    body(id) {
      check(bodies.has(id), id, 'missing collider or inactive level');
      return bodies.get(id);
    },
  };
}
