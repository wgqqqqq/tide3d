// Installed before application imports. The generator is local to this run.
const config = globalThis.__tideConfig;
if (config) {
  globalThis.__tideAgent = true;
  // An explicit, isolated slot for checkpoint transfer across fresh hosts.
  // Leave real disk-backed probes and ordinary runs untouched.
  if (config.saveSlot) {
    const slots = new Map();
    if (config.saveText != null) slots.set(config.saveSlot, config.saveText);
    globalThis.__tideStorage = {
      getItem: key => slots.get(key) ?? null,
      setItem: (key, value) => slots.set(key, value),
    };
  }
  // Track only GLBs requested while constructing the entry. Do not block
  // on arbitrary level promises, which may depend on future game ticks.
  const host = globalThis.__tideHost;
  if (host) {
    const loads = [];
    host.trackModel = (model) => loads.push(model);
    globalThis.__tideEndSetup = () => {
      delete host.trackModel;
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
