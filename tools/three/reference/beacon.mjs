// Run from the checkout root after building the Wasm and desktop hosts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from '../../compare/browser.mjs';
import { png } from '../../compare/frame-metrics.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const entry = 'examples/beacon-isles/main.ts';
const route = process.argv[3] ?? 'hunt';
assert.ok(['hunt', 'rescue'].includes(route));
const platform = process.argv[2] ?? 'all';
assert.ok(['all', 'web', 'macos'].includes(platform));
const out = resolve('target/beacon-check');
mkdirSync(out, { recursive: true });
const run = mkdtempSync(join(out, 'run-'));
console.log(run);
const inject =
  'const verificationRoute=' +
  JSON.stringify(route) +
  ';\n' +
  readFileSync(new URL('./beacon-probe.js', import.meta.url), 'utf8');
const game = await bundleGame(entry);
const test = await bundleGame(entry, {
  plugins: [
    {
      name: 'isles-test',
      setup(api) {
        api.onLoad({ filter: /beacon-isles[/\\]main\.ts$/ }, ({ path }) => ({
          contents: readFileSync(path, 'utf8') + '\n' + inject,
          loader: 'ts',
        }));
      },
    },
  ],
});
assert.notEqual(test.buildId, game.buildId);
const report = { route, build: game.buildId, verificationBuild: test.buildId };
const expected = [
  ...'menu port talk offer pursuit combat defeat retry assist suspended resumed strike volley returning turnin medal shop purchase supplies sell restock short bag equip rally paused muted locked denied dent fragile protected shell home west focus wave heal turn second grove restored report drop ring choice storm tree lockedSkill surge mastery resumeEast mill'.split(
    ' ',
  ),
  ...(route === 'hunt'
    ? 'thunder nova followup lastHit plume crossing'
    : 'chick walking waiting alongside crossing bell'
  ).split(' '),
  ...'map gate broken repaired occupied closed open escort arrival finish restart'.split(' '),
];

async function web() {
  const dir = join(run, 'web');
  mkdirSync(dir);
  const browser = await launch();
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    p.on('pageerror', (e) => {
      console.error(e);
      errors.push(String(e));
    });
    const files = {
      '/': ['text/html; charset=utf-8', readFileSync('tools/three/native/game.html')],
      '/game.js': ['text/javascript', test.bundle],
      '/backend.js': ['text/javascript', readFileSync('target/tide3d-three/backend.js')],
      '/backend_bg.wasm': ['application/wasm', readFileSync('target/tide3d-three/backend_bg.wasm')],
    };
    await p.route('http://127.0.0.1/**', (r) => {
      const file = files[new URL(r.request().url()).pathname];
      return file ? r.fulfill({ contentType: file[0], body: file[1] }) : r.fulfill({ status: 404 });
    });
    const records = [];
    for (let visit = 0; visit < 4; visit++) {
      if (visit) await p.reload();
      else await p.goto('http://127.0.0.1/');
      for (;;) {
        const handle = await p.waitForFunction(() => globalThis.nextIsles?.(), null, {
          timeout: 25000,
        });
        const record = await handle.jsonValue();
        await handle.dispose();
        records.push(record);
        console.log('Web', record.capture);
        // Stop travel before readback. Starting a new action first can capture the next screen.
        const actions = record.actions.slice();
        while (actions[0]?.startsWith('-')) await p.keyboard.up(actions.shift().slice(1));
        await p.screenshot({ path: join(dir, record.capture + '.png') });
        for (const action of actions) {
          if (action === 'click') await p.mouse.click(896, 720);
          else if (action.startsWith('+')) await p.keyboard.down(action.slice(1));
          else if (action.startsWith('-')) await p.keyboard.up(action.slice(1));
          else await p.keyboard.press(action);
        }
        if (record.done) break;
      }
    }
    report.browser = browser.version();
    const webgpu = await p.evaluate(() => !!document.querySelector('canvas')?.getContext('webgpu'));
    assert.ok(webgpu, 'Expected an active WebGPU canvas');
    await p.close();
    assert.deepEqual(errors, []);
    assert.deepEqual(
      records.map((r) => r.capture),
      expected,
    );
    return records;
  } finally {
    await browser.close();
  }
}

function macos() {
  const dir = join(run, 'macos');
  const save = join(run, 'save');
  const file = join(run, 'verification.js');
  mkdirSync(dir);
  mkdirSync(save);
  writeFileSync(file, test.bundle);
  for (let visit = 0; visit < 4; visit++) {
    execFileSync('target/release/tide-view', [file], {
      // Verification supplies its own keyboard/pointer edges. Real window
      // activation can otherwise pause the fight between two recorded inputs.
      env: {
        ...process.env,
        TIDE_SAVE_DIR: save,
        TIDE_VIEW_RECORD: dir,
        TIDE_VIEW_SURFACE_REPLAY: '1',
      },
      stdio: 'inherit',
      timeout: 90000,
    });
  }
  return expected.map((name) => {
    const data = JSON.parse(readFileSync(join(dir, name + '.json'), 'utf8'));
    assert.equal(data.state.capture, name);
    assert.equal(data.backend, 'Metal');
    writeFileSync(
      join(dir, name + '.png'),
      png(readFileSync(join(dir, name + '.rgba')), ...data.size),
    );
    return data;
  });
}
if (platform !== 'macos') report.web = await web();
if (platform !== 'web') report.macos = macos();
if (platform === 'all') {
  // Time spent travelling varies with input delivery. Compare gameplay outcomes.
  const logic = ({
    capture,
    phase,
    muted,
    wide,
    wind,
    shells,
    gate,
    lock,
    solid,
    beacon,
    items,
    saved,
    friends,
    npcCount,
    npc,
    page,
    quest,
    rpg,
    party,
    east,
    weather,
    scatter,
    crab,
    detail,
  }) => ({
    capture,
    phase,
    muted,
    wide,
    wind,
    shells,
    gate,
    lock,
    solid,
    beacon,
    items,
    saved,
    friends,
    npcCount,
    page,
    quest,
    scatter,
    branch: rpg.choices,
    experience: rpg.xp,
    skills: rpg.learned,
    points: rpg.points,
    weather: weather.weather,
    easternBattle: east.status,
    campaign: { gear: rpg.gear, inventory: rpg.inventory, coins: rpg.coins, equipment: rpg.equipment, quests: rpg.quests },
    battle: party.status,
    survivors: party.status === 'won' ? party.allies.map((a) => a.hp > 0) : undefined,
    crab,
    detail: { high: detail.high, low: detail.low, triangles: detail.selectedTriangles },
    state: npc.state,
    npcQuest: npc.quest,
    line: npc.line,
    reward: npc.reward,
    hp: npc.hp,
    enemyHp: npc.enemyHp,
  });
  for (const records of [report.web, report.macos.map((m) => m.state)]) {
    const at = (name) => records.find((r) => r.capture === name);
    for (const stage of ['restored', 'resumeEast']) assert.equal(at(stage).lock.hp, 1);
    assert.deepEqual(at('grove').party, at('restored').party, 'west squad checkpoint');
    assert.deepEqual(at('grove').rpg, at('restored').rpg, 'campaign checkpoint');
    assert.deepEqual(at('mastery').rpg, at('resumeEast').rpg, 'saved skill tree and branch');
    assert.deepEqual(at('mastery').clock, at('resumeEast').clock, 'weather and time during reload');
    assert.ok(at('grove').party.allies[1].healing > 0);
    if (route === 'rescue') {
      const bridge = at('alongside');
      assert.equal(bridge.cameraX, bridge.x, 'camera and HUD read the same committed bridge pose');
    }
    assert.equal(at('menu').scatter.objects, 351);
    assert.ok(at('menu').scatter.drawables < 40);
  }
  assert.deepEqual(
    report.web.map(logic),
    report.macos.map((m) => logic(m.state)),
  );
}
writeFileSync(join(run, 'report.json'), JSON.stringify(report, null, 2));
console.log('Verified', platform, expected.length, 'checkpoints per host', game.buildId);
