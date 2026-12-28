// Optional live browser probe. Measure the upstream sound graph before a
// private silent test sink. Nothing touches the OS volume or microphone.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { launch } from '../../compare/browser.mjs';

const root = resolve(process.argv[2] ?? process.env.TIDE_HILL_DIR ?? '../hillclimb');
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
const rev = git('rev-parse', 'HEAD');
assert.equal(rev, 'd96aff341aef9ce7e31f3fe7f741f42d114af35a');
assert.equal(git('status', '--porcelain'), '');
const { build } = createRequire(new URL('../native/package.json', import.meta.url))('esbuild');
const bundle = await build({
  stdin: {
    contents: `
  import { EngineAudio } from '@/game/audio/EngineAudio';
  import { createRaceAudio } from './tools/three/reference/race-audio.js';
  const source=new EngineAudio();
  source.setCar('weiss-blau-30');
  const engine={ audio:source,timer:{state:'running'} };
  const sound=createRaceAudio(engine);
  document.querySelector("button").onclick=()=>{
    sound.unlock();
    sound.update({phase:'racing'});
    engine.audio.update(2300,0.6,false,24);
  };
  globalThis.testAudio={source,engine,sound};`,
    resolveDir: resolve('.'),
  },
  alias: { '@': resolve(root, 'src') },
  bundle: true,
  write: false,
});
const browser = await launch();
try {
  const page = await browser.newPage();
  await page.setContent('<button>Enable</button>');
  await page.evaluate(() => {
    window.AudioContext = class extends AudioContext {
      constructor() {
        super();
        const sink = this.createGain();
        sink.gain.value = 0;
        sink.connect(super.destination);
        this.meter = this.createAnalyser();
        this.meter.connect(sink);
      }
      get destination() {
        return this.meter;
      }
    };
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.getByRole('button').click({ timeout: 3000 });
  await page.waitForFunction(() => testAudio.sound.stats.ready, null, { timeout: 3000 });
  const measurement = await page.evaluate(async () => {
    const { engine, source, sound } = testAudio;
    const { ctx } = source;
    async function sample() {
      const target = ctx.currentTime + 0.56;
      const timeout = performance.now() + 3000;
      while (ctx.currentTime < target) {
        if (performance.now() > timeout) throw Error('Web Audio clock stopped');
        await new Promise((done) => setTimeout(done, 20));
      }
      const pcm = new Float32Array(ctx.meter.fftSize);
      ctx.meter.getFloatTimeDomainData(pcm);
      return Math.sqrt(pcm.reduce((sum, x) => sum + x * x, 0) / pcm.length);
    }
    const driving = await sample();
    sound.update({ phase: 'paused' });
    const paused = await sample();
    sound.update({ phase: 'racing' });
    engine.audio.update(5100, 0.85, true, 38);
    const resumed = await sample();
    sound.update({ phase: 'racing', muted: true });
    const muted = await sample();
    const stats = sound.stats;
    sound.dispose();
    return { driving, paused, resumed, muted, stats };
  });
  const { driving, paused, resumed, muted } = measurement;
  assert(driving > 0.005 && resumed > 0.005);
  assert(paused < driving * 0.01 && muted < resumed * 0.01);
  console.log(
    JSON.stringify(
      {
        rev,
        browser: browser.version(),
        units: 'RMS at Web Audio analyser before silent sink',
        ...measurement,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
