export default function init() {
  return globalThis.__tideHost.init();
}
export function connect(canvas) {
  return globalThis.__tideHost.connect(canvas);
}
