// Duration is in 60 Hz simulation steps. A condition ends the current
// segment early without modifying simulation state. The control layouts
// use different speeds and battery denominations.
export function opening() {
  return [
    [24, '', 'hero'],
    [100, 'D', 'approach'],
    [30, 'D', 'blocked'],
    [1, 'E', 'startmine'],
    [1800, '', 'cargo', (s) => s.cargo > 0],
    [22, ''],
    [1, 'P', 'save'],
  ];
}
export function finish(pure) {
  const price = pure ? 2 : 3;
  return [
    [1, '', 'reload'],
    [2200, '', 'supply', (s) => s.stock >= price],
    [150, 'A'],
    [1, 'E', 'both'],
    [1300, '', 'storm', (s) => s.storm],
    [44, 'S', 'away'],
    [44, 'W'],
    // In the WebGL game E by the heater replaces a core. To add heat the
    // engineer has to walk up to the greenhouse. See its own player guide.
    ...(pure
      ? [
          [55, 'D'],
          [48, 'W'],
        ]
      : []),
    [2600, '', 'night', (s) => s.tick >= 3650],
    [1, 'E', 'service'],
    [1550, ''],
    [1, 'E'],
    [1450, ''],
    [1, 'E'],
    [1200, ''],
    [1, 'E'],
    [1400, '', 'late'],
    [1, 'E'],
    [4000, '', 'win', (s) => s.outcome !== 'play'],
    [1, 'R'],
    [2, '', 'reset'],
    [105, 'A'],
    [1, 'E', 'startheater'],
    [3800, '', 'reserve', (s) => s.cargo > 0],
    [1, 'R'],
    [2, '', 'fresh'],
    [10900, '', 'loss', (s) => s.outcome !== 'play'],
    [1, 'R'],
    [2, '', 'again'],
  ];
}
export function reserve(pure) {
  const price = pure ? 2 : 3;
  return [
    [1, '', 'reload'],
    [2200, '', 'supply', (s) => s.stock >= price],
    [150, 'A'],
    [1, 'E', 'both'],
    [1, 'Q', 'empty'],
    [2500, '', 'available', (s) => s.stock >= 1],
    [1, 'Q', 'booked'],
    [1, ''],
    [1, 'Q', 'twice'],
    [180, ''],
    [1, 'P', 'booksave'],
  ];
}
export function cancel() {
  return [
    [1, '', 'reload'],
    [1, 'X', 'cancel'],
    [1, ''],
    [1, 'X', 'repeat'],
    [1, ''],
    [1, 'Q', 'neworder'],
    [300, '', 'repair'],
    [1, 'P', 'continue'],
  ];
}
export function complete() {
  return [
    [1, '', 'reload'],
    [1300, '', 'complete', (s) => s.repairs > 0],
    [1, 'X', 'latecancel'],
    [3600, '', 'busy', (s) => s.cargo > 0 && s.stock > 0],
    [1, 'Q', 'queue'],
    [1, 'X', 'unqueue'],
    [1, 'R'],
    [2, '', 'reset'],
  ];
}
