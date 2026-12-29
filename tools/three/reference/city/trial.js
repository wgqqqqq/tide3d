// Same scripted work and counters for both embedded surfaces. Use the host's
// callback clock for intervals. Screenshots are taken during the holds.
let hold = -Infinity,
  seq = 0;
const times = [];
const stages = [
  [120, 'day'],
  [360, 'detour'],
  [660, 'night'],
  [960, 'ready'],
  [1080, 'open'],
];
globalThis.__cityTrial = (tick, ms, input) => {
  if (ms < hold || seq === stages.length) return { steps: 0 };
  input.closed = seq >= 1 && seq <= 3;
  input.zoom = seq === 1 || seq === 2;
  input.night = seq >= 2;
  const [stop, name] = stages[seq];
  const steps = Math.min(seq === 0 ? 1 : 6, stop - tick);
  if (seq === 0 && tick >= 19) times.push(ms);
  if (tick + steps !== stop) return { steps };
  seq++;
  hold = ms + 1550;
  return {
    steps,
    capture: name,
    intervals: seq === 1 ? times.slice(1).map((t, i) => +(t - times[i]).toFixed(3)) : undefined,
  };
};
