// Installed before application imports. The generator is local to this run.
const config = globalThis.__tideConfig;
if (config) {
  globalThis.__tideAgent = true;
  // Track only GLBs requested while constructing the entry. Do not block
  // on arbitrary level promises, which may depend on future game ticks.
  const host = globalThis.__tideHost;
  const parse = host?.parseGLB;
  if (parse) {
    const loads = [];
    host.parseGLB = (bytes) => {
      const model = parse(bytes);
      loads.push(model);
      return model;
    };
    globalThis.__tideEndSetup = () => {
      host.parseGLB = parse;
      return loads;
    };
  }
  globalThis.__tideSeed = config.seed;
  globalThis.__tideStart = globalThis.__native?.clock() ?? performance.now();
  let state = config.seed;
  Math.random = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
