import { inventoryBinding, resourceAmounts } from './inventory.js';
import { Group, MeshBasicMaterial } from '@tide3d/three';

const amount = (n) => Number.isSafeInteger(n) && n >= 0;
const positive = (n) => Number.isFinite(n) && n > 0;
const validName = (id) => typeof id === 'string' && id.trim();
// Keep the handle stable for callers, with the current state exposed read-only.
const states = new WeakMap();
function fields(patch, base) {
  if (
    typeof patch !== 'object' ||
    patch === null ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(patch))
  )
    throw TypeError('Expected a plain building state');
  const result = { ...base };
  for (const [name, value] of Object.entries(patch)) {
    if (
      !validName(name) ||
      name === '__proto__' ||
      !(Number.isFinite(value) || typeof value === 'boolean' || typeof value === 'string') ||
      (base && (!Object.hasOwn(base, name) || typeof value !== typeof base[name]))
    )
      throw TypeError('Invalid building state field ' + name);
    result[name] = value;
  }
  return Object.freeze(result);
}
function building(shape, id, defaults, saved) {
  const row = Object.freeze({
    ...shape,
    id,
    get state() {
      return states.get(this);
    },
  });
  states.set(row, saved === undefined ? defaults : fields(saved, defaults));
  return row;
}

// Block cells whose open area intersects the footprint. A shared cell may have
// multiple occupants. GridObstacle preserves the other owners on release.
function navigationBinding({ grid, origin = [0, 0], cellSize = 1 }) {
  if (
    typeof grid?.obstacle !== 'function' ||
    !positive(cellSize) ||
    !Array.isArray(origin) ||
    origin.length !== 2 ||
    !origin.every(Number.isFinite)
  )
    throw TypeError('Invalid site navigation');
  const [ox, oz] = origin;
  return (row) => {
    const cells = [];
    const minX = Math.max(0, Math.floor((row.x - row.width / 2 - ox) / cellSize + 0.5));
    const minZ = Math.max(0, Math.floor((row.z - row.depth / 2 - oz) / cellSize + 0.5));
    const endX = Math.min(grid.width, Math.ceil((row.x + row.width / 2 - ox) / cellSize + 0.5));
    const endZ = Math.min(grid.height, Math.ceil((row.z + row.depth / 2 - oz) / cellSize + 0.5));
    for (let z = minZ; z < endZ; z++) for (let x = minX; x < endX; x++) cells.push([x, z]);
    return cells.length ? { grid, cells } : {};
  };
}

function point(position) {
  const [x, z] = position?.isVector3 ? [position.x, position.z] : position;
  if (![x, z].every((n) => Number.isFinite(n) && Math.abs(n) <= 1e9))
    throw RangeError('Invalid XZ location');
  return [x, z];
}
function overlap(a, b) {
  return (
    Math.abs(a.x - b.x) * 2 < a.width + b.width - 1e-8 &&
    Math.abs(a.z - b.z) * 2 < a.depth + b.depth - 1e-8
  );
}

// The catalog is borrowed. Records survive streaming. Each mounted clone has
// its own level scope so teardown removes IDs, tags and bodies together.
export function buildSite(
  level,
  scopeFor,
  id,
  {
    pieces,
    navigation,
    grid = 1,
    y = 0,
    inventory: source,
    blocked,
    persist = false,
    active = true,
  },
) {
  if (
    !validName(id) ||
    !positive(grid) ||
    grid < 1e-5 ||
    !Number.isFinite(y) ||
    (blocked !== undefined && typeof blocked !== 'function')
  )
    throw TypeError('Invalid build site');
  const reserve = navigation === undefined ? undefined : navigationBinding(navigation);
  const catalog = new Map();
  for (const [key, p] of Object.entries(pieces)) {
    if (
      !validName(key) ||
      (p.onSync !== undefined && typeof p.onSync !== 'function') ||
      (p.navBlock !== undefined && typeof p.navBlock !== 'boolean') ||
      !p.model?.isObject3D ||
      p.size?.length !== 3 ||
      !Array.from(p.size).every(positive) ||
      !Array.isArray(p.tags ?? []) ||
      !(p.tags ?? []).every(validName)
    )
      throw TypeError('Invalid building piece ' + key);
    p.model.traverse((node) => {
      if (node.isBone || node.isSkinnedMesh) throw TypeError('Expected a static model for ' + key);
    });
    catalog.set(key, {
      model: p.model,
      size: [...p.size],
      cost: resourceAmounts(p.cost ?? {}),
      solid: p.solid !== false,
      state: fields(p.state === undefined ? {} : p.state),
      onSync: p.onSync,
      navBlock: p.navBlock !== false,
      tags: [...(p.tags ?? [])],
    });
  }
  const store = inventoryBinding(source);
  const inventory = store.inventory;
  let next = 1,
    ghost,
    syncing = false,
    disposed = false;
  const records = new Map(),
    mounted = new Map();
  const live = () => {
    if (disposed) throw Error('Build site disposed');
    if (syncing) throw Error('Cannot mutate the build site during onSync');
  };
  function shape(key, position, turn = 0) {
    const piece = catalog.get(key);
    if (!piece || !Number.isSafeInteger(turn))
      throw TypeError('Invalid building or orientation ' + key);
    const [x, z] = point(position).map((v) => Math.round(v / grid) * grid || 0);
    const [w, height, d] = piece.size;
    turn = ((turn % 4) + 4) % 4;
    return { key, x, z, turn, width: turn % 2 ? d : w, depth: turn % 2 ? w : d, height };
  }
  function evaluate(key, position, turn) {
    live();
    const row = Object.freeze(shape(key, position, turn));
    let reason;
    if (!active) reason = 'inactive';
    else if (Array.from(records.values()).some((other) => overlap(row, other))) reason = 'occupied';
    else if (blocked?.(row)) reason = 'blocked';
    else if (!inventory.has(catalog.get(key).cost)) reason = 'resources';
    return reason ? { ...row, ok: false, reason } : { ...row, ok: true };
  }
  function transform(node, row) {
    node.position.set(row.x, y, row.z);
    node.rotation.y = (row.turn * Math.PI) / 2;
  }
  function sync(row, model) {
    const apply = catalog.get(row.key).onSync;
    if (!apply || !model) return;
    syncing = true;
    try {
      if (typeof apply(model, row.state, row)?.then === 'function')
        throw TypeError('Building onSync must be synchronous');
    } finally {
      syncing = false;
    }
  }
  function setState(id, patch) {
    live();
    const row = records.get(id);
    if (!row) return false;
    const before = row.state;
    const next = fields(patch, before);
    if (Object.keys(next).every((k) => Object.is(before[k], next[k]))) return true;
    const model = mounted.get(id)?.model;
    states.set(row, next);
    try {
      sync(row, model);
    } catch (error) {
      states.set(row, before);
      sync(row, model);
      throw error;
    }
    return true;
  }
  function mount(row) {
    const scope = scopeFor();
    const piece = catalog.get(row.key);
    try {
      const root = new Group();
      root.name = row.id;
      const model = piece.model.clone();
      root.add(model);
      sync(row, model);
      transform(root, row);
      scope.add(root);
      scope.register(row.id, root, piece.tags);
      if (piece.solid) {
        const collider = new Group();
        collider.userData.buildingId = row.id;
        collider.position.set(row.x, y + row.height / 2, row.z);
        scope.add(collider);
        const size = [row.width, row.height, row.depth];
        if (reserve && piece.navBlock) {
          level.barrier(collider, { size, ...reserve(row) });
        } else scope.body(collider, { type: 'static', size });
      }
      mounted.set(row.id, { dispose: scope.dispose, model });
    } catch (error) {
      scope.dispose();
      throw error;
    }
  }
  function hide() {
    if (!ghost) return;
    ghost.root.removeFromParent();
    ghost.mat.dispose();
    ghost = undefined;
  }
  function setActive(value) {
    live();
    if (active === value) return;
    if (!value) {
      hide();
      for (const scope of mounted.values()) scope.dispose();
      mounted.clear();
    } else {
      try {
        for (const row of records.values()) mount(row);
      } catch (err) {
        for (const scope of mounted.values()) scope.dispose();
        mounted.clear();
        throw err;
      }
    }
    active = value;
  }
  function snapshot() {
    return {
      version: 2,
      next,
      inventory: store.snapshot(),
      buildings: Array.from(records.values(), ({ id, key, x, z, turn, state }) => ({
        ...(Object.keys(state).length ? { state: { ...state } } : {}),
        id,
        key,
        x,
        z,
        turn,
      })),
    };
  }
  function restore(saved) {
    if (
      saved?.version !== 2 ||
      !Array.isArray(saved.buildings) ||
      !amount(saved.next) ||
      !saved.next
    )
      throw Error('Invalid building checkpoint');
    const checked = new Map();
    for (const data of saved.buildings) {
      const number = Number(data.id?.slice(id.length + 1));
      const row = shape(data.key, [data.x, data.z], data.turn);
      if (
        !amount(number) ||
        number < 1 ||
        number >= saved.next ||
        data.id !== id + '/' + number ||
        checked.has(data.id) ||
        row.x !== data.x ||
        row.z !== data.z ||
        row.turn !== data.turn ||
        Array.from(checked.values()).some((r) => overlap(r, row))
      )
        throw Error('Invalid saved building ' + data.id);
      checked.set(data.id, building(row, data.id, catalog.get(row.key).state, data.state));
    }
    store.restore(saved.inventory);
    next = saved.next;
    for (const [key, row] of checked) records.set(key, row);
  }
  const site = {
    get active() {
      return active;
    },
    get buildings() {
      return [...records.values()];
    },
    get mounted() {
      return active ? [...records.values()] : [];
    },
    setState,
    setActive,
    check: evaluate,
    hide,
    snapshot,
    get inventory() {
      return inventory;
    },
    preview(key, position, turn) {
      const result = evaluate(key, position, turn);
      if (!active) return result;
      if (ghost?.key !== key) {
        hide();
        const root = new Group().add(catalog.get(key).model.clone());
        const mat = new MeshBasicMaterial({ transparent: true, opacity: 0.55, depthWrite: false });
        root.traverse((node) => {
          if (node.isMesh) node.material = mat;
        });
        ghost = { key, root, mat };
        level.add(root);
      }
      transform(ghost.root, result);
      ghost.mat.color.setHex(result.ok ? 0x4fffb7 : 0xff4763);
      return result;
    },
    place(key, position, turn) {
      const { ok, reason, ...shape } = evaluate(key, position, turn);
      if (!ok) return;
      const row = building(shape, id + '/' + next, catalog.get(key).state);
      if (!inventory.spend(catalog.get(key).cost, () => mount(row))) return;
      next++;
      records.set(row.id, row);
      hide();
      return row;
    },
    remove(id, { refund = false } = {}) {
      live();
      const row = records.get(id);
      if (!row) return false;
      const cost = catalog.get(row.key).cost;
      const release = () => mounted.get(id)?.dispose();
      if (refund) inventory.grant(cost, release);
      else release();
      mounted.delete(id);
      records.delete(id);
      return true;
    },
    dispose() {
      if (disposed) return;
      setActive(false);
      disposed = true;
      catalog.clear();
    },
  };
  const initial = active;
  active = false;
  if (persist) level.persist('build:' + id, { save: snapshot, restore });
  level.own(site);
  setActive(initial);
  return site;
}
