// Object3D owns two fresh Matrix4 instances. Until the first public access,
// only the host and instrumented Matrix4 methods can write them. Keep the exact Array
// object and permanently switch back to a normal property on read or write.
function exposeElements(data) {
  this.__tideHandle?.expose();
  // A direct elements replacement also retires the scanner's pending cell.
  if (this.__tideMatrixRaw?.__tidePull) matrixStorage.call(this);
  this.__tideMatrixRaw = null;
  Object.defineProperty(this, 'elements', {
    enumerable: true,
    configurable: true,
    writable: true,
    value: data,
  });
}
function readElements() {
  const data = this.__tideMatrixStorage;
  exposeElements.call(this, data);
  return data;
}
// Internal readers (lighting, skinning, copies) and public .elements observe
// the same Array. An isolated internal read (for example, inspecting winding
// while capturing a draw layout) need not force eager writes for the entire
// animation. A second pull makes the private reader eager. Public .elements
// exposure always bypasses this policy immediately.
function matrixStorage() {
  const data = this.__tideMatrixRaw;
  if (data?.__tidePull) {
    data.__tidePull(data);
    if (data.__tidePulled) data.__tidePull = false;
    else {
      Object.defineProperty(data, '__tidePulled', { value: true });
      data.__tidePull = null;
    }
  }
  return data;
}
function watchElements(matrix) {
  const elements = matrix.elements;
  Object.defineProperty(elements, '__tideMatrixStamp', { writable: true, value: 0 });
  Object.defineProperty(elements, '__tidePull', { writable: true, value: null });
  Object.defineProperty(matrix, '__tideMatrixRaw', { writable: true, value: elements });
  Object.defineProperty(matrix, '__tideMatrixStorage', { get: matrixStorage });
  Object.defineProperty(matrix, 'elements', {
    enumerable: true,
    configurable: true,
    get: readElements,
    set: exposeElements,
  });
}

// Object3D.copy and explicit world updates pass through these methods. None
// return an array reference. Invalidate our stamp before any write, keeping
// the public elements getter intact until application code actually reads it.
function trackInternalWrites(core) {
  const begin = core.indexOf('class Matrix4 {');
  if (begin < 0) return core;
  for (const signature of ['copy( m )', 'compose( position, quaternion, scale )', 'multiplyMatrices( a, b )']) {
    const start = core.indexOf('\n\t' + signature + ' {', begin);
    const end = core.indexOf('\n\t}', start);
    if (start < 0 || end < start || end - start > 8192) continue;
    const body = core.slice(start, end)
      .replace('const te = this.elements;', 'const te = this.__tideMatrixStorage ?? this.elements; if (this.__tideMatrixStorage) { te.__tideMatrixStamp = 0; this.__tideHandle?.touch(); }')
      .replace(/const ([mab])e = \1\.elements;/g, 'const $1e = $1.__tideMatrixStorage ?? $1.elements;');
    core = core.slice(0, start) + body + core.slice(end);
  }
  return core;
}

// Scene and camera matrices used for a particular shader pass are often never
// read on a group or a bone. Keep Object3D's read-only, non-enumerable handle
// stable. Store the matrix on its owner so it dies in the same collection.
// Only a sealed/frozen object needs the weak fallback.
function drawMatrixState() {
  const key = Symbol();
  const sealed = new WeakMap();
  return (object) => {
    // A transparent proxy and its target must share both the handles and
    // the pending snapshot. Install the slot only on first use.
    if (Object.hasOwn(object, key)) return object[key];
    if (Object.isExtensible(object)) {
      const state = { publish: undefined };
      Object.defineProperty(object, key, { value: state });
      return state;
    }
    // A previously sealed object cannot acquire a shared slot. Keep its
    // existing weak fallback and prepare both matrices immediately.
    if (!sealed.has(object)) sealed.set(object, { publish: null });
    return sealed.get(object);
  };
}
function deferredMatrix(Type, stateFor) {
  const cached = Symbol();
  return {
    get() {
      const state = stateFor(this);
      if (state[cached]) return state[cached];
      const matrix = state[cached] = new Type();
      // The first read of either matrix permanently exposes the pair.
      // Publish after caching this handle so a read of its sibling is safe.
      const publish = state.publish;
      state.publish = null;
      if (publish) publish(this);
      return matrix;
    },
  };
}

// Only transform objects owned by Object3D need setters. Other vectors keep
// their original constructors and data properties. A module-private marker
// selects this overload without changing user calls or constructor arity.
function localTransform() {}
function prepareLayout(source, { sharedFields, lazyMatrices }) {
  if (!source.includes("const REVISION = '188';")) return source;
  const start = source.indexOf('class Object3D extends EventDispatcher {');
  const end = source.indexOf('this.pivot = null;', start) + 'this.pivot = null;'.length;
  if (start < 0 || end <= start || end - start > 16384) return source;
  let prefix = source.slice(0, start);
  let body = source.slice(start, end);
  if (sharedFields) {
    for (const [type, names] of [
      ['Vector3', ['x', 'y', 'z']],
      ['Quaternion', ['_x', '_y', '_z', '_w']],
    ]) {
      const at = prefix.indexOf('class ' + type + ' {');
      const target = 'this.' + names[0] + ' = x;';
      const assignment = prefix.indexOf(target, at);
      if (at < 0 || assignment < at || assignment - at > 2048) return source;
      const init = names.map((name) => "y(this, '" + name + "', " + (name === '_w' ? '1' : 'z') + ');');
      prefix = prefix.slice(0, assignment) +
        'if (x === localTransform) { ' + init.join(' ') + ' return; }\n' +
        prefix.slice(assignment);
    }
    // The native SDK shares mask accessors just like local vectors. Keep
    // older bundles without a mask hook on the ordinary constructor path.
    prefix = prefix.replace('this.mask = 1 | 0;',
      'const layout = Object3D[Symbol.for("tide3d.objectLayout")]; ' +
      'if (layout?.mask) layout.mask(this, 1); else this.mask = 1 | 0;');
    prefix += '\n' + localTransform + '\n';
    const locals = [
      ['position', 'new Vector3()', 'new Vector3(localTransform, layout.vector, 0)'],
      ['scale', 'new Vector3( 1, 1, 1 )', 'new Vector3(localTransform, layout.vector, 1)'],
      ['quaternion', 'new Quaternion()', 'new Quaternion(localTransform, layout.rotation, 0)'],
    ];
    for (const [name, ordinary, tracked] of locals) {
      const line = 'const ' + name + ' = ' + ordinary + ';';
      if (!body.includes(line)) return source;
      body = body.replace(line, 'const ' + name + ' = layout ? ' + tracked + ' : ' + ordinary + ';');
    }
    body = body.replace('super();', 'super();\nconst layout = Object3D[Symbol.for("tide3d.objectLayout")];');
    let count = 0;
    body = body.replace(
      /this\.(parent|children|matrixAutoUpdate|matrixWorldAutoUpdate|matrixWorldNeedsUpdate|matrix|matrixWorld|pivot|visible|layers) = ([^;]*);/g,
      (line, key, expr) => {
        count++;
        const hook = key === 'layers' ? 'layout?.mask' : 'layout';
        return "if (" + hook + ") layout.node(this, '" + key + "', " + expr + '); else ' + line;
      },
    );
    if (count !== 10) return source;
  }
  if (lazyMatrices) {
    prefix += '\n' + drawMatrixState + '\n' + deferredMatrix + '\nconst pendingDrawMatrices = drawMatrixState();\n';
    for (const [name, type] of [['modelViewMatrix', 'Matrix4'], ['normalMatrix', 'Matrix3']]) {
      prefix += 'const lazy' + type + ' = deferredMatrix(' + type + ', pendingDrawMatrices);\n';
      const line = name + ': {\n\t\t\t\tvalue: new ' + type + '()\n\t\t\t}';
      if (!body.includes(line)) return source;
      body = body.replace(line, name + ': globalThis.__native?.createTransformTree ? lazy' + type + ' : ' + line.slice(name.length + 2));
    }
    prefix += 'lazyMatrix4.get[Symbol.for("tide3d.pendingDrawMatrices")] = pendingDrawMatrices;\n';
  }
  return prefix + body + source.slice(end);
}

export function nativeTreeCore(source, { sharedFields = true, lazyMatrices = true } = {}) {
  if (source.includes('function watchElements(')) return source;
  source = prepareLayout(source, { sharedFields, lazyMatrices });
  const begin = source.indexOf('class Object3D extends EventDispatcher {');
  const target = 'this.matrixWorld = new Matrix4();';
  const at = source.indexOf(target, begin);
  if (begin < 0 || at < begin || at - begin > 16384 || source.includes('function watchElements('))
    return source;
  const end = at + target.length;
  return (
    trackInternalWrites(source.slice(0, begin)) +
    [exposeElements, readElements, matrixStorage, watchElements].join('\n') +
    '\n' +
    source.slice(begin, end) +
    '\nif (globalThis.__native?.createTransformTree) { watchElements(this.matrix); watchElements(this.matrixWorld); }\n' +
    source.slice(end).replace(/this\.children\.(?:push|splice)\([^;]*?\);/g, (operation) =>
      'this.__tideHandle?.reset(); ' + operation)
  );
}
