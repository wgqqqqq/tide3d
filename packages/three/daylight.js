// Sky uniforms follow the r188 addon. Only these values cross the bridge.
// The camera and detached lighting captures run the same Rust/WGSL model.
import { BackSide, BoxGeometry, Color, Mesh, MeshBasicMaterial, Vector3 } from './three.core.js';

function parameters() {
  const values = {
    sunPosition: new Vector3(),
    sunSize: 1,
    showSunDisc: 1,
    rayleigh: 1,
    turbidity: 2,
    mieCoefficient: 0.005,
    mieDirectionalG: 0.8,
    mieDirectionalGSpread: 0,
    mieColor: new Color(0.451084, 0.681483, 1),
    mieAlbedo: new Color(1, 1, 1),
    absorptionScale: 1,
    absorptionColor: new Color(0.3125, 1, 0.04375),
    cloudScale: 0.0002,
    cloudSpeed: 0.00002,
    cloudCoverage: 0.4,
    cloudDensity: 0.4,
    cloudElevation: 0.5,
    time: 0,
  };
  return Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }]));
}
export class Sky extends Mesh {
  isSky = true;
  #sun = new Vector3();
  constructor() {
    super(
      new BoxGeometry(),
      new MeshBasicMaterial({ side: BackSide, depthWrite: false, fog: false }),
    );
    this.frustumCulled = false;
    this.material.uniforms = parameters();
  }
  tideAtmosphere() {
    const u = this.material.uniforms;
    const sun = this.#sun.copy(u.sunPosition.value).normalize();
    if (!sun.lengthSq() && Number.isFinite(sun.lengthSq())) sun.set(0, 1, 0);
    const values = new Float32Array([
      sun.x,
      sun.y,
      sun.z,
      u.sunSize.value,
      u.rayleigh.value,
      u.turbidity.value,
      u.mieCoefficient.value,
      u.mieDirectionalG.value,
      ...u.mieColor.value.toArray(),
      u.mieDirectionalGSpread.value,
      ...u.mieAlbedo.value.toArray(),
      u.absorptionScale.value,
      ...u.absorptionColor.value.toArray(),
      u.showSunDisc.value,
      u.cloudScale.value,
      u.time.value * u.cloudSpeed.value,
      u.cloudCoverage.value,
      u.cloudDensity.value,
      u.cloudElevation.value,
      1,
      0,
      0,
    ]);
    if (!values.every(Number.isFinite))
      throw Error('TIDE_SKY_UNSUPPORTED: expected finite sky parameters');
    if (
      values[22] < 0 ||
      values[22] > 1 ||
      values[24] < 0 ||
      values[24] > 1 ||
      values[20] < 0 ||
      values[23] < 0
    )
      throw Error('TIDE_SKY_UNSUPPORTED: invalid cloud parameters');
    return values;
  }
  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}
