import * as T from '@tide3d/three';
import { box, ink, white, ochre, aqua, red, amber } from './port';

export function skiff() {
  const boat = new T.Group();
  const jets = new T.CylinderGeometry(0.5, 0.5, 1, 12);
  const glass = new T.MeshStandardMaterial({ color: 0x194070, metalness: 0.62, roughness: 0.19 });
  box(boat, ink, 0, 0.17, 0, 1.9, 0.39, 2.8);
  box(boat, white, 0, 0.41, 0, 1.92, 0.16, 2.82);
  box(boat, ochre, 0, 0.56, -0.16, 1.55, 0.34, 2.06);
  box(boat, ink, 0, 0.69, -0.32, 1.5, 0.17, 1.47);
  box(boat, glass, 0, 0.94, -0.32, 1.26, 0.47, 1.05);
  box(boat, white, 0, 1.21, -0.3, 1.45, 0.105, 1.28);
  box(boat, ink, 0, 1.31, -0.33, 0.44, 0.14, 0.48);
  box(boat, aqua, 0, 1.4, -0.34, 0.34, 0.065, 0.26);
  box(boat, ink, 0, 0.94, 0.22, 0.044, 0.51, 0.05);
  box(boat, aqua, 0, 0.76, 0.24, 1.25, 0.025, 0.036);
  for (const side of [-1, 1]) {
    const x = side * 0.97;
    box(boat, white, side * 0.625, 0.95, 0.19, 0.087, 0.5, 0.086);
    box(boat, white, x, 0.43, 0.05, 0.34, 0.4, 2.98);
    box(boat, ochre, x, 0.68, 0.3, 0.32, 0.12, 2.44);
    box(boat, ochre, x * 0.73, 0.39, -1.48, 0.37, 0.47, 1.51).rotation.y = 0.5 * side;
    box(boat, ink, x, 0.38, 1.36, 0.51, 0.51, 0.73, jets).rotation.x = Math.PI / 2;
    box(boat, aqua, x, 0.38, 1.74, 0.36, 0.36, 0.028, jets).rotation.x = Math.PI / 2;
    box(boat, ink, x, 0.38, 1.76, 0.23, 0.23, 0.028, jets).rotation.x = Math.PI / 2;
    box(boat, side === 1 ? aqua : red, x, 0.77, 0.85, 0.21, 0.066, 0.25);
    box(boat, ink, x * 0.41, 0.5, 1.11, 0.49, 0.12, 0.55);
    for (let i = 0; i < 4; i++)
      box(boat, white, x * 0.41, 0.57, 0.92 + 0.12 * i, 0.4, 0.036, 0.033);
    for (let i = 0; i < 3; i++) box(boat, ink, x, 0.757, -0.42 + 0.13 * i, 0.319, 0.024, 0.056);
    box(boat, red, x * 0.52, 0.34, 1.43, 0.46, 0.058, 0.054);
  }
  box(boat, ink, -0.52, 1.6, -0.02, 0.028, 0.84, 0.028);
  box(boat, amber, -0.52, 2.04, -0.02, 0.07, 0.08, 0.07);
  return boat;
}
export function boom() {
  const gate = new T.Group();
  gate.name = 'breakwater';
  gate.position.set(0, 0.85, -10);
  box(gate, ink, 0, 0, 0, 11.8, 1.2, 0.56);
  for (let i = -9; i <= 9; i++)
    box(gate, ochre, i * 0.59, 0, 0.31, 0.32, 1.11, 0.08).rotation.z = -0.42;
  for (const y of [-0.57, 0.57]) box(gate, red, 0, y, 0.33, 11.85, 0.07, 0.08);
  for (const x of [-5.64, 5.64]) {
    box(gate, ink, x, 0.32, 0, 0.62, 2.6, 0.83);
    box(gate, red, x, 1.72, 0, 0.43, 0.36, 0.43);
    box(gate, white, x, 0.1, 0.44, 0.44, 0.72, 0.06);
  }
  return gate;
}

// The lower tip of the marker sits behind the boom. V cycles depth comparisons.
export function waypoint() {
  const sign = new T.Mesh(
    new T.PlaneGeometry(2.2, 2.2),
    new T.ShaderMaterial({
      vertexShader: `varying vec2 p;void main(){p=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader: `varying vec2 p;void main(){
    float d=abs(p.x)+abs(p.y);
    if(d>.93||(d<.79&&d>.23))discard;
    gl_FragColor=vec4(.025,3.,2.4,1.);
  }`,
    }),
  );
  sign.renderOrder = 20;
  sign.position.set(0, 2.02, -11.1);
  return sign;
}
