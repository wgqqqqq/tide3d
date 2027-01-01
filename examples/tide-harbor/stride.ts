import * as N from '@tide3d/three/webgpu';

function stride() {
  // A distance phase makes a stationary agent hold its pose automatically.
  const phase = N.positionWorld.x.add(N.positionWorld.z).mul(3.75);
  const swing = N.sin(phase);
  const weights = N.uv();
  return N.positionLocal.add(N.vec3(0, weights.y.mul(swing.mul(swing)), weights.x.mul(swing)));
}

export function crewMaterial(idPass: boolean, keeper = false) {
  const positionNode = stride();
  if (idPass) return new N.MeshBasicNodeMaterial({ color: keeper ? 0 : 0xffffff, positionNode });
  return new N.MeshStandardNodeMaterial({
    positionNode,
    vertexColors: true,
    emissive: keeper ? 0x704810 : 0,
    roughness: keeper ? 0.4 : 0.75,
  });
}
