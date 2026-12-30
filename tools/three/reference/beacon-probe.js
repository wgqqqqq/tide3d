// Appended to the example only for verification. No game state is written.
// Each step returns a host input command once its observed predicate holds.
const hunting = verificationRoute === 'hunt';
const chosenSpell = hunting ? 'nova' : 'rush';
const readGuard = () => {
  const npc = getNPC(game.find('lan')).snapshot();
  return { ...npc, ...npc.behavior };
};
const readIsles = () => ({
  ...story.snapshot(),
  tick: game.tick,
  cameraX: camera.position.x,
  phase: session.phase,
  muted: game.audio.muted,
  wide: map,
  x: game.find('player').position.x,
  z: game.find('player').position.z,
  courier: game.find('courier').position.z,
  wind: goals.get('wind'),
  shells: goals.get('shells'),
  gate: goals.get('gate'),
  lock: game.levels.gameplay().components.gate,
  solid: game.physics.overlapSphere([0, 0.3, -7], 0.09).length,
  beacon: goals.get('beacon'),
  items: [...picked],
  saved,
  friends: game.query('friend').length,
  npcCount: game.query('npc').length,
  npc: readGuard(),
  lanX: game.find('lan').position.x,
  lanZ: game.find('lan').position.z,
  crab: game.find('reef.crab').visible,
  detail: game.levels.detail.snapshot(),
});
const stages =
  getNPC(game.find('lan')).behavior.quest === 'available'
    ? [
        ['menu', (s) => s.phase === 'menu' && s.tick > 10 && s.detail.low === 26, 'click'],
        [
          'port',
          (s) =>
            s.phase === 'playing' &&
            s.npc.state === 'patrol' &&
            s.lanX < -2.2 &&
            s.detail.high === 26,
          'KeyE',
        ],
        ['talk', (s) => s.npc.line?.includes('港口'), 'KeyE'],
        ['offer', (s) => s.npc.line?.includes('F'), 'KeyE'],
        ['pursuit', (s) => s.npc.quest === 'active' && s.npc.state === 'chasing' && s.lanX > -0.85],
        ['combat', (s) => s.npc.state === 'fighting' && s.npc.hp === 5 && s.npc.enemyHp === 14],
        ['defeat', (s) => s.npc.quest === 'failed' && s.npc.hp === 0, 'KeyE'],
        [
          'retry',
          (s) => s.npc.state === 'fighting' && s.npc.hp === 5 && s.npc.enemyHp === 14,
          'KeyF',
        ],
        ['assist', (s) => s.npc.hp === 5 && s.npc.enemyHp === 11 && s.saved, 'KeyP'],
        ['suspended', (s) => s.phase === 'paused' && s.npc.enemyHp === 11],
      ]
    : goals.get('wind') === 0
      ? [
          [
            'resumed',
            (s) =>
              s.phase === 'menu' &&
              s.npc.state === 'fighting' &&
              s.npc.hp === 5 &&
              s.npc.enemyHp === 11 &&
              s.crab,
            'Space',
          ],
          ['strike', (s) => s.npc.hp === 4 && s.npc.enemyHp === 9, 'click'],
          ['volley', (s) => s.npc.hp === 3 && s.npc.enemyHp === 4, 'KeyF'],
          ['returning', (s) => s.npc.state === 'returning' && !s.crab && s.npc.enemyHp === 0],
          [
            'turnin',
            (s) => s.npc.state === 'idle' && s.npc.quest === 'ready' && s.lanX === -2,
            'KeyE',
          ],
          [
            'medal',
            (s) =>
              s.npc.reward === '巡港星章' &&
              s.npc.quest === 'completed' &&
              s.saved &&
              s.rpg.coins === 12 &&
              s.quest === 'arm',
            'KeyB',
          ],
          ['shop', (s) => s.page === 'shop', 'Digit1'],
          ['purchase', (s) => s.rpg.gear.includes('staff') && s.rpg.coins === 4, 'Digit2'],
          ['supplies', (s) => s.rpg.inventory.amounts.spark === 1 && s.rpg.coins === 2, 'Digit3'],
          ['sell', (s) => s.rpg.coins === 3 && !s.rpg.inventory.amounts.spark, 'Digit2'],
          ['restock', (s) => s.rpg.coins === 1 && s.rpg.inventory.amounts.spark === 1, 'Digit2'],
          [
            'short',
            (s) => s.rpg.coins === 1 && s.rpg.inventory.amounts.spark === 1 && s.message === '金币不足',
            'KeyI',
          ],
          ['bag', (s) => s.page === 'bag' && !s.rpg.equipment.hand, 'Digit1'],
          ['equip', (s) => s.rpg.equipment.hand === 'staff' && s.quest === 'grove', 'KeyX'],
          ['rally', (s) => !s.page && s.party.positions.reef[0] < -5, 'KeyP'],
          ['paused', (s) => s.phase === 'paused', 'KeyM'],
          ['muted', (s) => s.muted && s.phase === 'paused', 'KeyM', 'KeyP', '+ArrowUp'],
          ['locked', (s) => s.z < -6.19, 'KeyE'],
          ['denied', (s) => !s.gate && s.z > -6.3 && s.courier === -4, '-ArrowUp', 'KeyJ'],
          ['dent', (s) => s.lock.hp === 2, 'KeyJ'],
          ['fragile', (s) => s.lock.hp === 1, 'KeyJ'],
          [
            'protected',
            (s) => s.lock.hp === 1 && !s.gate && s.lock.blocked && s.solid === 1,
            '+KeyS',
          ],
          ['shell', (s) => s.shells === 1 && s.z >= 4.9, '-KeyS', '+KeyW'],
          ['home', (s) => s.z <= 0.2, '-KeyW', '+KeyA'],
          ['west', (s) => s.grove && s.x <= -14.7 && s.wind === 1 && s.saved, '-KeyA'],
          [
            'focus',
            (s) =>
              s.canAssist &&
              s.party.allies.every((a) => a.target === 'violet') &&
              s.party.enemies[0].hp <= 18 &&
              s.party.allies[0].threat > 0 &&
              s.party.enemies[0].target === 'reef',
            'KeyF',
          ],
          ['wave', (s) => s.rpg.cooldowns.wave > 0 && s.party.enemies[0].hp <= 9],
          ['heal', (s) => s.party.allies[1].healing > 0 && s.party.allies[1].threat > 0, 'KeyH'],
          [
            'turn',
            (s) =>
              !s.rpg.inventory.amounts.spark &&
              s.party.enemies[0].hp === 0 &&
              s.party.allies.every((a) => a.target === 'ember'),
          ],
          [
            'second',
            (s) => s.canAssist && !s.rpg.cooldowns.wave && s.party.enemies[0].hp === 0,
            'KeyF',
          ],
          [
            'grove',
            (s) =>
              s.quest === 'report' &&
              s.party.status === 'won' &&
              s.rpg.coins === 7 &&
              s.rpg.gear.includes('ring') &&
              s.rpg.level === 2 &&
              s.saved,
          ],
        ]
      : !story.snapshot().route
        ? [
            [
              'restored',
              (s) =>
                s.phase === 'menu' &&
                s.tick > 10 &&
                s.wind === 1 &&
                s.shells === 1 &&
                s.items.includes('grove.wind') &&
                s.npc.reward === '巡港星章' &&
                !s.crab &&
                s.party.status === 'won' &&
                s.rpg.equipment.hand === 'staff' &&
                s.quest === 'report' &&
                s.rpg.coins === 7,
              'Space',
            ],
            ['report', (s) => s.phase === 'playing' && s.quest === 'report', 'KeyI'],
            [
              'drop',
              (s) => s.page === 'bag' && s.rpg.looted.includes('grove') && !s.rpg.equipment.ring,
              'Digit3',
            ],
            ['ring', (s) => s.rpg.equipment.ring === 'ring', 'KeyX', 'KeyE'],
            [
              'choice',
              (s) =>
                s.quest === 'east' &&
                s.rpg.level === 3 &&
                s.rpg.points === 2 &&
                s.page === 'choice' &&
                !s.route &&
                s.rpg.equipment.head === 'crown',
              hunting ? 'Digit1' : 'Digit2',
            ],
            [
              'storm',
              (s) =>
                s.route === verificationRoute &&
                s.weather.weather === 'storm' &&
                s.weather.particles > 0 &&
                !s.page,
              'KeyK',
            ],
            ['tree', (s) => s.page === 'skills' && s.rpg.points === 2, 'Digit2'],
            [
              'lockedSkill',
              (s) => s.message.includes('叠浪') && s.rpg.points === 2 && !s.rpg.learned.length,
              'Digit1',
            ],
            [
              'surge',
              (s) => s.rpg.learned.includes('surge') && s.rpg.points === 1,
              hunting ? 'Digit2' : 'Digit3',
            ],
            [
              'mastery',
              (s) => s.rpg.learned.includes(chosenSpell) && s.rpg.points === 0 && s.saved,
            ],
          ]
        : [
            [
              'resumeEast',
              (s) =>
                s.phase === 'menu' &&
                s.tick > 10 &&
                s.route === verificationRoute &&
                s.weather.weather === 'storm' &&
                s.rpg.learned.includes(chosenSpell),
              'Space',
              '+KeyD',
            ],
            ['mill', (s) => s.mill && s.x >= 14.7 && s.wind === 2, '-KeyD'],
            ...(hunting
              ? [
                  [
                    'thunder',
                    (s) => s.east.enemies[0].hp < 74 && s.east.status === 'active',
                    'KeyF',
                  ],
                  ['nova', (s) => s.rpg.cooldowns.nova > 0 && s.east.enemies[0].hp <= 51],
                  ['followup', (s) => !s.rpg.cooldowns.nova && s.east.status === 'active', 'KeyF'],
                  ['lastHit', (s) => !s.rpg.cooldowns.nova && s.east.status === 'active', 'KeyF'],
                  [
                    'plume',
                    (s) =>
                      s.east.status === 'won' &&
                      s.quest === 'light' &&
                      s.rpg.equipment.back === 'plume' &&
                      !s.rpg.gear.includes('bell') &&
                      s.weather.weather === 'clear',
                    '+ArrowLeft',
                  ],
                  ['crossing', (s) => s.x < 0.2, '-ArrowLeft', 'KeyQ'],
                ]
              : [
                  [
                    'chick',
                    (s) => s.escort.status === 'idle' && s.weather.weather === 'storm',
                    'KeyE',
                  ],
                  ['walking', (s) => s.escort.status === 'moving' && s.escort.position[0] < 14],
                  ['waiting', (s) => s.escort.status === 'waiting', '+ArrowLeft'],
                  ['alongside', (s) => s.x < 8 && s.escort.status === 'moving'],
                  ['crossing', (s) => s.x < 0.2, '-ArrowLeft'],
                  [
                    'bell',
                    (s) =>
                      s.escort.status === 'arrived' &&
                      s.quest === 'light' &&
                      s.rpg.equipment.back === 'bell' &&
                      !s.rpg.gear.includes('plume') &&
                      s.weather.weather === 'clear',
                    'KeyQ',
                  ],
                ]),
            ['map', (s) => s.wide && s.detail.low === 26, 'KeyQ', '+ArrowUp'],
            [
              'gate',
              (s) => s.z < -5.14 && !s.gate && s.courier === -4 && s.lock.hp === 1,
              '-ArrowUp',
              'KeyJ',
            ],
            [
              'broken',
              (s) => s.gate && !s.lock.hp && s.lock.open && !s.lock.blocked && !s.solid,
              'KeyG',
            ],
            [
              'repaired',
              (s) => s.lock.open && s.lock.hp === 3 && s.courier < -6.55 && s.courier > -7.4,
              'KeyT',
            ],
            [
              'occupied',
              (s) => s.lock.open && !s.lock.blocked && !s.solid && s.courier < -8.3,
              'KeyT',
            ],
            ['closed', (s) => !s.lock.open && s.lock.blocked && s.solid === 1 && s.gate, 'KeyE'],
            [
              'open',
              (s) => s.lock.open && s.gate && !s.solid && !s.lock.blocked && s.courier < -8.3,
              '+ArrowUp',
            ],
            ['escort', (s) => s.z < -13.7, '-ArrowUp'],
            ['arrival', (s) => s.courier === -14 && !s.beacon, 'KeyE'],
            [
              'finish',
              (s) =>
                s.phase === 'finished' &&
                s.beacon === 1 &&
                s.saved &&
                !s.quest &&
                s.rpg.coins === (hunting ? 25 : 22) &&
                s.rpg.xp === 300 &&
                s.clock.hour === 21,
              'KeyR',
            ],
            [
              'restart',
              (s) =>
                s.phase === 'playing' &&
                s.items.length === 0 &&
                !s.wind &&
                !s.beacon &&
                !s.gate &&
                s.lock.hp === 3 &&
                s.lock.blocked &&
                s.solid === 1 &&
                !s.shells &&
                s.courier === -4 &&
                s.friends === 1 &&
                s.npcCount === 1 &&
                s.npc.quest === 'available' &&
                s.quest === 'badge' &&
                !s.rpg.xp &&
                !s.route &&
                s.escort.status === 'idle' &&
                s.weather.weather === 'clear' &&
                !s.rpg.coins &&
                !s.rpg.gear.includes('staff') &&
                s.party.status === 'active' &&
                s.npc.hp === 6 &&
                s.npc.enemyHp === 16 &&
                !s.npc.reward &&
                s.crab &&
                s.detail.high === 26,
            ],
          ];
let sequence = 0,
  lastTick = 0;
globalThis.readIsles = readIsles;
globalThis.nextIsles = () => {
  const state = readIsles();
  const [capture, match, ...actions] = stages[sequence];
  if (state.tick - lastTick > 540)
    throw Error('Timed out at ' + capture + ' ' + JSON.stringify(state));
  if (state.tick - lastTick < (capture === 'finish' ? 27 : 9) || !match(state)) return null;
  lastTick = state.tick;
  return { capture, ...state, actions, done: ++sequence === stages.length };
};
if (globalThis.__tideHost.native) {
  const step = globalThis.__step;
  globalThis.__step = (ms) => {
    if (sequence >= stages.length) {
      globalThis.__tideReplayProbe = { done: true };
      return;
    }
    step(ms);
    const sample = (globalThis.__tideReplayProbe = globalThis.nextIsles());
    if (!sample) return;
    sample.audio = globalThis.__tideHost.soundStatus();
    for (const action of sample.actions) {
      if (action === 'click') {
        for (const down of [true, false])
          globalThis.__pointerButton(innerWidth * 0.7, innerHeight * 0.9, down);
      } else if (action.startsWith('+') || action.startsWith('-')) {
        globalThis.__keyboard(action.slice(1), action[0] === '+');
      } else {
        globalThis.__keyboard(action, true);
        globalThis.__keyboard(action, false);
      }
    }
  };
}
