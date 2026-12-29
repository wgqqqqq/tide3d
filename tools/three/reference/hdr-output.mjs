// The probe replaces the demo scene only in the verification bundle.
// Compare display output to the local three.js WebGLRenderer. Constant
// swatches isolate the tone curve without depending on blur kernel shape.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from '../../compare/browser.mjs';
import { checkGame } from './game-check.mjs';

const swatches = [
  [0xffffff, 0],
  [0xffffff, 0.02],
  [0xffffff, 0.18],
  [0xffffff, 0.5],
  [0xffffff, 1],
  [0xff8020, 2],
  [0x52cbff, 4],
  [0xffbcca, 8],
];
const shots = [
  ['black', 0, 0],
  ['dim', 0.55, 0],
  ['normal', 1, 0],
  ['raised', 1.5, 0],
  ['glow', 0.55, 0.75],
];
function setup(three, world, eye, colors) {
  world.clear();
  world.background = new three.Color(0);
  world.fog = null;
  world.add(new three.AmbientLight(0xffffff, 0.01));
  eye.position.set(0, 0, 5);
  eye.lookAt(0, 0, 0);
  eye.fov = (2 * Math.atan(0.5) * 180) / Math.PI;
  eye.aspect = 1.6;
  eye.updateProjectionMatrix();
  const slab = new three.PlaneGeometry(1, 5);
  for (let i = 0; i < colors.length; i++) {
    const [emissive, emissiveIntensity] = colors[i];
    const material = new three.MeshStandardMaterial({
      color: 0,
      metalness: 1,
      emissive,
      emissiveIntensity,
    });
    const tile = new three.Mesh(slab, material);
    tile.position.x = i - 3.5;
    world.add(tile);
  }
}

const driver = `
const settings=$SHOTS;
let stage=-1;
game.levels.add('meter',level=>{
  ($SETUP)(T,scene,camera,$SWATCHES);
  const bloom=level.own(new Bloom({threshold:1,radius:0.5,strength:0}));
  game.postProcess=bloom;
  game.renderer.toneMapping=T.ACESFilmicToneMapping;
  const advance=()=>{
    const [,exposure,strength]=settings[++stage];
    game.renderer.toneMappingExposure=exposure;
    bloom.strength=strength;
  };
  advance();
  level.onInput('exposure',advance);
});
game.levels.go('meter');
const read=()=>({stage,exposure:game.renderer.toneMappingExposure});
const stops=settings.map(([tag],i)=>[tag,s=>s.stage===i,i+1<settings.length?()=>tap('KeyT'):null]);
`
  .replace('$SHOTS', JSON.stringify(shots))
  .replace('$SETUP', setup.toString())
  .replace('$SWATCHES', JSON.stringify(swatches));
const { run, report } = await checkGame(
  'glow-lab',
  driver,
  shots.map((s) => s[0]),
  (rows) => {
    assert.deepEqual(
      rows.map((r) => r.exposure),
      shots.map((s) => s[1]),
    );
  },
);

const upstream = resolve(process.env.THREE_DIR || '../three.js', 'build');
const browser = await launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.route('http://127.0.0.1/**', (r) => {
    const name = new URL(r.request().url()).pathname;
    if (name === '/')
      return r.fulfill({ contentType: 'text/html', body: '<body style="margin:0">' });
    if (!['/three.module.js', '/three.core.js'].includes(name)) return r.fulfill({ status: 404 });
    return r.fulfill({ contentType: 'text/javascript', body: readFileSync(join(upstream, name)) });
  });
  await page.goto('http://127.0.0.1/');
  const revision = await page.evaluate(async () => {
    const T = (globalThis.T = await import('/three.module.js'));
    const r = (globalThis.r = new T.WebGLRenderer({ preserveDrawingBuffer: true }));
    r.setSize(1280, 800);
    r.toneMapping = T.ACESFilmicToneMapping;
    document.body.appendChild(r.domElement);
    globalThis.eye = new T.PerspectiveCamera();
    globalThis.world = new T.Scene();
    return T.REVISION;
  });
  await page.addScriptTag({ content: 'globalThis.setup=' + setup.toString() });
  async function sample(data) {
    return page.evaluate(async (encoded) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + encoded;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      return Array.from({ length: 8 }, (_, i) =>
        [...ctx.getImageData(((i + 0.5) * img.width) / 8, img.height / 2, 1, 1).data].slice(0, 3),
      );
    }, data.toString('base64'));
  }
  assert.equal(revision, '188', 'Use the same three.js revision as the game bundle');
  const results = { revision, swatches, shots: [] };
  for (const [tag, exposure, strength] of shots) {
    // At a constant tile centre a normalized blur preserves the extracted
    // brightness. Feed its analytic sum to three.js for the glow case.
    const colors = swatches.map(([color, power]) => [
      color,
      power + Math.max(0, power - 1) * strength,
    ]);
    await page.evaluate(
      ({ colors, exposure }) => {
        setup(T, world, eye, colors);
        r.toneMappingExposure = exposure;
        r.render(world, eye);
        world.children.forEach((o) => o.material?.dispose());
        world.children.at(-1).geometry.dispose();
      },
      { colors, exposure },
    );
    const reference = await sample(
      await page.screenshot({ path: join(run, 'three-' + tag + '.png') }),
    );
    const row = { tag, exposure, strength, reference };
    for (const host of ['web', 'macos'].filter((k) => report[k])) {
      const actual = await sample(readFileSync(join(run, host, tag + '.png')));
      const expected = reference.flat();
      const maxDelta = Math.max(...actual.flat().map((v, i) => Math.abs(v - expected[i])));
      row[host] = { actual, maxDelta };
      console.log('three r' + revision, tag, host, 'max delta', maxDelta);
    }
    results.shots.push(row);
  }
  writeFileSync(join(run, 'photometry.json'), JSON.stringify(results, null, 2));
  // Reject a missing render even if both hosts happen to return black.
  const at = (tag) => results.shots.find((row) => row.tag === tag).reference;
  assert.ok(
    at('black')
      .flat()
      .every((n) => n === 0),
  );
  assert.ok(at('normal')[2][0] > 100 && at('normal')[2][0] < 150);
  assert.ok(at('dim')[2][0] < at('raised')[2][0]);
  assert.ok(at('glow')[5][1] > at('dim')[5][1]);
  for (const row of results.shots)
    for (const host of ['web', 'macos'].filter((k) => report[k]))
      assert.ok(row[host].maxDelta <= 2, host + ' ' + row.tag + ' differs from three.js');
} finally {
  await browser.close();
}
