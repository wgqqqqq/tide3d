// Keep camera motion independent of simulation ownership. The caller controls
// the lens, timing and offsets (including any shake or lateral anticipation).
export function followRoute(
  camera,
  route,
  s,
  x = 0,
  { offset = 0, height = 3, distance = 7, ahead = 8, lead = 0, targetHeight = 0.5, turn = 1 } = {},
) {
  if (![s, x, offset, height, distance, ahead, lead, targetHeight, turn].every(Number.isFinite))
    throw TypeError('Expected finite route camera parameters');
  if (turn < 0 || turn > 1) throw RangeError('Camera turn must be between 0 and 1');
  const frame = route.frame(s);
  const eye = frame.point(x + offset, height, distance);
  const aim = frame.point(x, targetHeight, -ahead);
  if (turn) aim.lerp(route.frame(s + ahead).point(x + lead, targetHeight), turn);
  camera.position.copy(eye);
  camera.lookAt(aim);
  return camera;
}
