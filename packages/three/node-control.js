// Lower structured, side-effect-free material control to the existing expression
// graph. Both the native fragment program and GLSL consume the same selections.
// Storage statements stay ordered and use actual WGSL branches.
import { asNode, branchSelect, expressionScope } from './node-expressions.js';

// null means all lanes are active. false means the code is unreachable.
// A node is a scalar predicate evaluated per fragment. Sharing masks as locals
// prevents nested joins from duplicating their entire history in emitted GLSL.
const shared = (node) => asNode(node.toVar());
function not(a) {
  if (a === null) return false;
  if (a === false) return null;
  const { negations } = scope;
  if (!negations.has(a)) negations.set(a, shared(a.not()));
  return negations.get(a);
}
function and(a, b) {
  if (a === null || b === false || a === b) return b;
  if (b === null || a === false) return a;
  return shared(a.and(b));
}

// Unrolling produces constant index comparisons. Fold only literal pairs,
// after the same f32 conversion as the view records. Uniforms stay live.
function mask(test) {
  if (test?.args.length !== 2 || !test.args.every((x) => x.isLiteral)) return test;
  const [a, b] = test.args.map((x) => Math.fround(x.value));
  if (!Number.isFinite(a) || !Number.isFinite(b)) return test;
  switch (test.op) {
    case 'equal':
      return a === b ? null : false;
    case 'notEqual':
      return a !== b ? null : false;
    case 'lessThan':
      return a < b ? null : false;
    case 'greaterThan':
      return a > b ? null : false;
    case 'lessThanEqual':
      return a <= b ? null : false;
    case 'greaterThanEqual':
      return a >= b ? null : false;
    default:
      return test;
  }
}

let scope;
function active() {
  const { loop, path } = scope;
  return loop ? and(path, and(loop.alive, loop.remaining)) : path;
}

function write(local, before, next) {
  if (!scope.before.has(local)) scope.before.set(local, before);
  const mask = active();
  return mask === null ? next : mask === false ? before : branchSelect(mask, next, before);
}

function capture(fn, path, loop) {
  const parent = scope;
  const block = (scope = {
    path,
    loop,
    before: new Map(),
    body: [],
    budget: parent?.budget ?? { remaining: 32 },
    negations: parent?.negations ?? new WeakMap(),
  });
  try {
    block.result = expressionScope(fn, write);
    if (parent) {
      for (const [local, prior] of block.before)
        if (!parent.before.has(local)) parent.before.set(local, prior);
    }
    return block;
  } catch (error) {
    for (const [local, prior] of block.before) local.args[0] = prior;
    throw error;
  } finally {
    scope = parent;
  }
}

export function captureFunction(fn) {
  // A helper inherits the caller's predicate but cannot exit its loop.
  return capture(fn, scope ? active() : null, null);
}

export function emitStorage(statement) {
  if (!scope) throw Error('Storage statements must be inside Fn');
  if (scope.loop) throw TypeError('Storage writes inside material Loop are unsupported');
  scope.body.push(statement);
}

export function If(test, fn) {
  return conditional(test, fn, true);
}

function conditional(test, fn, allowStorage) {
  if (!scope) throw Error('If must be inside Fn');
  const owner = scope;
  let remaining = null,
    storage = false,
    closed = false;
  function branch(condition, body, first) {
    if (scope !== owner || closed) throw Error('Inactive If chain');
    if (storage) throw TypeError('Storage If does not support chained branches');
    const current = mask(condition);
    const predicate = and(remaining, current);
    const block = capture(body, and(scope.path, predicate), scope.loop);
    if (block.body.length) {
      if (!allowStorage) throw TypeError('Storage writes inside Switch are unsupported');
      if (!first || block.before.size)
        throw TypeError('Cannot mix storage and local writes or chained branches in If');
      emitStorage({ test: condition, body: block.body });
      storage = true;
    }
    remaining = and(remaining, not(current));
  }
  branch(asNode(test), fn, true);
  const chain = {
    ElseIf(test, body) {
      branch(asNode(test), body, false);
      return chain;
    },
    Else(body) {
      branch(null, body, false);
      closed = true;
    },
  };
  return chain;
}

// r188 StackNode.Case builds an ordered if/else chain. Freeze the selector
// version once, then reuse the existing path masks for joins and loop exits.
export function Switch(value) {
  if (!scope) throw Error('Switch must be inside Fn');
  const owner = scope;
  const selector = asNode(value);
  let branches,
    closed = false;
  function check(body) {
    if (scope !== owner || closed) throw Error('Inactive Switch chain');
    if (typeof body !== 'function') throw TypeError('Expected a Switch callback');
  }
  const chain = {
    Case(...labels) {
      const body = labels.pop();
      check(body);
      if (!labels.length) throw TypeError('Case requires at least one value');
      let test = selector.equal(labels[0]);
      for (let i = 1; i < labels.length; i++) test = test.or(selector.equal(labels[i]));
      if (branches) branches.ElseIf(test, body);
      else branches = conditional(test, body, false);
      return chain;
    },
    Default(body) {
      check(body);
      if (!branches) throw TypeError('Default requires a preceding Case');
      closed = true;
      branches.Else(body);
    },
  };
  return chain;
}

// Restrict bounds to exactly representable integer literals. A changing
// uniform belongs in a predicate, never in the compile-time trip count.
function loopRange(input) {
  const options = typeof input === 'number' ? { end: input } : input;
  const keys = ['start', 'end', 'name', 'type', 'condition', 'update'];
  if (
    !options ||
    typeof options !== 'object' ||
    Object.keys(options).some((k) => !keys.includes(k))
  )
    throw TypeError('Loop requires a constant count or range');
  const { name = 'i', type = 'int', update = 1 } = options;
  const reverse = options.end === undefined;
  if (
    (options.start === undefined &&
      (reverse || (options.condition && options.condition !== '<'))) ||
    (reverse && options.condition && options.condition !== '>=')
  )
    throw TypeError('Loop with an explicit condition requires both start and end');
  const end = reverse ? 0 : options.end;
  const start = reverse ? options.start - 1 : (options.start ?? 0);
  const condition =
    options.condition ?? (reverse || (options.start !== undefined && start > end) ? '>=' : '<');
  if (
    (options.start !== undefined && !Number.isInteger(options.start)) ||
    ![start, end, update].every((x) => Number.isInteger(x) && Math.abs(x) <= 16777216) ||
    update <= 0 ||
    !['float', 'int'].includes(type) ||
    typeof name !== 'string' ||
    !/^[A-Za-z_]\w*$/.test(name) ||
    !['<', '<=', '>', '>='].includes(condition)
  )
    throw TypeError('Invalid Loop range, index or update');
  const step = condition.startsWith('>') ? -update : update;
  const count = Math.max(
    0,
    Math.ceil((end - start + (condition.endsWith('=') ? Math.sign(step) : 0)) / step),
  );
  return { start, step, name, count };
}

export function Loop(range, body) {
  if (!scope) throw Error('Loop must be inside Fn');
  if (arguments.length !== 2 || typeof body !== 'function')
    throw TypeError('Loop requires one range and a body');
  const { start, step, name, count } = loopRange(range);
  // Charge the whole tree of nested loops against one expansion budget.
  if ((scope.budget.remaining -= count) < 0)
    throw RangeError('Loop exceeds 32 unrolled iterations');
  const loop = { alive: null, remaining: null };
  const path = active();
  for (let n = 0; n < count && loop.alive !== false; n++) {
    loop.remaining = null;
    capture(() => body({ [name]: asNode(start + n * step) }), path, loop);
  }
}

function exit(stop) {
  const loop = scope?.loop;
  if (!loop) throw Error((stop ? 'Break' : 'Continue') + ' must be inside Loop');
  // Only lanes that reached Break leave future iterations. In particular a
  // prior Continue skips this Break and rejoins at the next loop header.
  if (stop) loop.alive = and(loop.alive, not(and(scope.path, loop.remaining)));
  else loop.remaining = and(loop.remaining, not(scope.path));
}
export function Break() {
  exit(true);
}
export function Continue() {
  exit(false);
}
