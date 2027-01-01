const press = (action, tick, until = tick + 1) => [
  { tick, action, pressed: true },
  { tick: until, action, pressed: false },
];

// The fixed input recording is shared by WebGL, WebGPU and QuickJS.
export const events = [
  ...press('right', 2, 94),
  ...press('blockAll', 110),
  ...press('blockAll', 150),
  ...press('pick', 240),
  ...press('divert', 241),
  ...press('track', 300),
  ...press('track', 350),
  ...press('strike', 530),
  ...press('strike', 540),
  ...press('strike', 555),
  ...press('view', 680),
  ...press('view', 755),
  ...press('view', 835),
  ...press('save', 1000),
  ...press('ignite', 1300),
  ...press('ignite', 1350),
  ...press('right', 1400, 1492),
  ...press('ignite', 1590),
].sort((a, b) => a.tick - b.tick);
export const ticks = 1600;
export const levels = [
  80, 120, 180, 240, 245, 330, 400, 540, 555, 600, 735, 815, 910, 1000, 1300, 1350, 1450, 1500,
  1505, 1520, 1585, 1590, 1600,
];
export const shots = [120, 245, 330, 540, 735, 815, 1300, 1520, 1600];
export function trial(audit) {
  return {
    seed: 42,
    ticks,
    events,
    saveSlot: 'tide-harbor.v4',
    stepsPerFrame: 1,
    frames: ticks,
    ...(audit ? { levelTicks: levels, sampleFrames: shots } : {}),
  };
}
