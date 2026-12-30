// Local QA for the application's opt-in development inspection API.
// Drive ordinary keyboard listeners. Never change application state directly.
const step = globalThis.__step;
const position = () => [client.g.p.x, client.g.p.z];
let start,
  title,
  tick = 0;
globalThis.__step = (ms) => {
  if (tick === 0 && !globalThis.client) throw new Error('No inspection API after startup');
  if (tick === 1) {
    if (client.city.renderer.isTideRenderer) client.city.renderer.info.measureTimings = true;
    title = client.mode();
    if (title !== 'title') throw new Error('Expected a title screen');
    __keyboard('Enter', true);
    __keyboard('Enter', false);
    start = position();
    __keyboard('KeyW', true);
  }
  step(ms);
  if (tick === 35) {
    __keyboard('KeyW', false);
    const end = position();
    const displacement = Math.hypot(end[0] - start[0], end[1] - start[1]);
    if (client.mode() !== 'game' || !(displacement > 0))
      throw new Error('Application did not enter gameplay and move');
    globalThis.__tideReplayProbe = {
      title,
      mode: client.mode(),
      start,
      end,
      displacement,
      render: client.city.renderer.info.render,
      details: client.city.renderer.info.tide,
    };
  }
  tick++;
};
