// Keep cheap draw counters live. Stage clocks cross the QuickJS boundary
// several times per pass and are only needed by a timing observer.
const disabled = () => null;
const webClock = () => globalThis.performance?.now() ?? null;

export function renderClock(info) {
  if (!info?.measurePhases && !info?.measureTimings && !globalThis.__tideHost?.measureTimings)
    return disabled;
  return globalThis.__native?.clock ?? webClock;
}

// Capture a single native submission, including the previously submitted
// frame on deferred hosts. Never cache this across views or rejected draws.
export function readDrawStats(backend, render, counters) {
  if (backend.draw_stats) {
    const row = backend.draw_stats();
    render.calls = row[0];
    counters.path = row[1];
    counters.instances = row[2];
    counters.visibilityDispatches = row[3];
  } else {
    render.calls = backend.draws();
    counters.path = backend.path();
    counters.instances = backend.instances();
    counters.visibilityDispatches = backend.dispatches();
  }
}
