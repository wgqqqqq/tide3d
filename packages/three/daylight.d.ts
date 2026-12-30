import { BoxGeometry, Mesh, MeshBasicMaterial, Vector3, Color } from './index.js';
type NumericInputs =
  | 'sunSize'
  | 'showSunDisc'
  | 'rayleigh'
  | 'turbidity'
  | 'mieCoefficient'
  | 'mieDirectionalG'
  | 'mieDirectionalGSpread'
  | 'absorptionScale'
  | 'cloudScale'
  | 'cloudSpeed'
  | 'cloudCoverage'
  | 'cloudDensity'
  | 'cloudElevation'
  | 'time';
type SkyInputs = Record<NumericInputs, { value: number }> & {
  sunPosition: { value: Vector3 };
  mieColor: { value: Color };
  mieAlbedo: { value: Color };
  absorptionColor: { value: Color };
};
export class Sky extends Mesh<BoxGeometry, MeshBasicMaterial & { uniforms: SkyInputs }> {
  constructor();
  readonly isSky: true;
  dispose(): void;
}
