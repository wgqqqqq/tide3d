// Object3D owns two fresh Matrix4 instances. Until the first public access,
// only the host and instrumented Matrix4 methods can write them. Keep the exact Array
// object and permanently switch back to a normal property on read or write.
function exposeElements(data) {
  this.__tideHandle?.expose();
  this.__tideMatrixStorage = null;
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
function watchElements(matrix) {
  const elements = matrix.elements;
  Object.defineProperty(elements, '__tideMatrixStamp', { writable: true, value: 0 });
  Object.defineProperty(matrix, '__tideMatrixStorage', { writable: true, value: elements });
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

export function nativeTreeCore(source) {
  const begin = source.indexOf('class Object3D extends EventDispatcher {');
  const target = 'this.matrixWorld = new Matrix4();';
  const at = source.indexOf(target, begin);
  if (begin < 0 || at < begin || at - begin > 16384 || source.includes('function watchElements('))
    return source;
  const end = at + target.length;
  return (
    trackInternalWrites(source.slice(0, begin)) +
    [exposeElements, readElements, watchElements].join('\n') +
    '\n' +
    source.slice(begin, end) +
    '\nif (globalThis.__native?.createTransformTree) { watchElements(this.matrix); watchElements(this.matrixWorld); }\n' +
    source.slice(end).replace(/this\.children\.(?:push|splice)\([^;]*?\);/g, (operation) =>
      'this.__tideHandle?.reset(); ' + operation)
  );
}
