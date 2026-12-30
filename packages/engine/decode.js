// Custom hosts supply a decoder. The game bundler resolves this module
// directly to its pinned loader, so apps without models can drop both.
export function parseGLB(data) {
  const host = globalThis.__tideHost;
  if (!host?.parseGLB) throw new Error('TIDE_MISSING_GLTF: use a game host with parseGLB()');
  return host.parseGLB(data);
}
