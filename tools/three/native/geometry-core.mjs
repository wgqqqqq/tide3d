import { nativeTreeCore } from './tree-core.mjs';

// Inject a single optional fast path into the pinned r188 native bundle.
// Keep the original constructor, super(), metadata, and fallback body. This
// transform never writes the upstream source or the standalone Web SDK.
export function nativeGeometryCore(source) {
  let core = source.toString();
  // Development checkouts of other revisions use their own constructors.
  if (!core.includes("const REVISION = '188';")) return core;
  const hook = 'if (this[Symbol.for("tide3d.generateGeometry")]?.()) return;';
  for (const name of ['PlaneGeometry', 'BoxGeometry', 'SphereGeometry', 'CylinderGeometry']) {
    const start = core.indexOf('class ' + name + ' extends BufferGeometry {');
    const parameters = core.indexOf('this.parameters = {', start);
    const end = core.indexOf('};', parameters);
    const body = core.slice(start, end);
    if (
      start < 0 ||
      parameters < start ||
      end < parameters ||
      end - start > 4096 ||
      !body.includes("this.type = '" + name + "'") ||
      body.includes('setAttribute(')
    ) {
      throw new Error('Unsupported three.core.js layout in ' + name + ' (expected r188)');
    }
    if (!core.startsWith('\n' + hook, end + 2))
      core = core.slice(0, end + 2) + '\n' + hook + core.slice(end + 2);
  }
  return nativeTreeCore(core);
}
