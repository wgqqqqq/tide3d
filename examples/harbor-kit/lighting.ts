/// <reference path="../showcase/assets.d.ts" />
import * as T from '@tide3d/three';
import studio from '../showcase/studio.bin';
export function studioLight() {
  const probe = new T.DataTexture(
    new Uint16Array(studio.buffer, studio.byteOffset, studio.byteLength / 2),
    256,
    128,
    T.RGBAFormat,
    T.HalfFloatType,
  );
  probe.mapping = T.EquirectangularReflectionMapping;
  probe.colorSpace = T.LinearSRGBColorSpace;
  probe.flipY = true;
  probe.minFilter = probe.magFilter = T.LinearFilter;
  probe.needsUpdate = true;
  return probe;
}
