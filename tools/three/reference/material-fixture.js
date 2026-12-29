import * as T from 'three';
// Same source on upstream WebGL, Tide3D WebGPU, and native QuickJS.
const k = globalThis.probeName;
const r = new T.WebGLRenderer();
r.setSize(640, 400);
document.body.appendChild(r.domElement);
const scene = new T.Scene(),
  camera = new T.OrthographicCamera(-2, 2, 1, -1, 0.1, 20);
camera.position.z = 3;
const geo = new T.PlaneGeometry(1.6, 1.6);
const target = new T.WebGLRenderTarget(640, 400, {
  type: T.HalfFloatType,
  samples: k === 'msaa' ? 4 : 0,
});
const output = new T.Scene();
output.add(new T.Mesh(new T.PlaneGeometry(4, 2), new T.MeshBasicMaterial({ map: target.texture })));
const attr = k === 'attribute',
  mat = k === 'matrices';
if (attr)
  geo.setAttribute(
    'aTint',
    new T.InstancedBufferAttribute(new Float32Array([1, 0, 0, 0, 1, 0]), 3),
  );
const shader = new T.ShaderMaterial({
  // A skipped upload or reading element zero instead of one must fail visually.
  uniforms: mat
    ? {
        transforms: {
          value: [
            new T.Matrix4().makeTranslation(6, 0, 0),
            new T.Matrix4().makeTranslation(0, 0.42, 0),
          ],
        },
      }
    : {},
  vertexShader: [
    attr ? 'attribute vec3 aTint;' : '',
    mat ? 'uniform mat4 transforms[2];' : '',
    'varying vec3 tint;',
    'void main(){',
    attr ? 'tint=aTint;' : 'tint=vec3(0.0,1.0,0.0);',
    'mat4 model=modelViewMatrix;',
    k === 'automatic'
      ? '#ifdef USE_INSTANCING\nmodel=model*instanceMatrix;\n#endif'
      : 'model=model*instanceMatrix;',
    'gl_Position=projectionMatrix*model*' + (mat ? 'transforms[1]*' : '') + 'vec4(position,1.0);',
    '}',
  ].join('\n'),
  fragmentShader: 'varying vec3 tint; void main(){gl_FragColor=vec4(tint,1.0);}',
});
// Positive controls for vertex displacement and derivative-based procedural shading.
if (k === 'wave' || k === 'derivative') {
  shader.uniforms.offset = { value: Math.PI / 2 };
  shader.vertexShader =
    'uniform float offset; varying vec2 coord; void main() { coord=uv; vec3 p=position; p.y+=sin(offset)*0.42; gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(p,1.0); }';
  shader.fragmentShader =
    k === 'wave'
      ? 'varying vec2 coord; void main(){ gl_FragColor=vec4(0.0,1.0,0.0,1.0); }'
      : 'varying vec2 coord; void main(){ float w=fwidth(coord.x); gl_FragColor=vec4(0.0,step(0.0001,w),0.0,1.0); }';
}
if (k === 'coord' || k === 'coord-screen')
  shader.fragmentShader =
    'void main(){gl_FragColor=gl_FragCoord.y < 120.0 && dFdy(gl_FragCoord.y)>0.0 ? vec4(1.,0.,0.,1.) : vec4(0.,1.,0.,1.);}';
if (k === 'ids')
  shader.vertexShader = shader.vertexShader.replace(
    'tint=vec3(0.0,1.0,0.0);',
    'tint = gl_InstanceID == 0 ? vec3(1.,0.,0.) : vec3(0.,1.,0.);',
  );
let hooks = 0;
const basic = new T.MeshBasicMaterial({ color: 0xff0000 });
basic.onBeforeCompile = (s) => {
  hooks++;
  s.fragmentShader = s.fragmentShader.replace(
    '#include <opaque_fragment>',
    'gl_FragColor=vec4(0.0,1.0,0.0,1.0);',
  );
};
const obj = new T.InstancedMesh(geo, k === 'hook' ? basic : shader, 2);
obj.frustumCulled = false;
for (let i = 0; i < 2; i++) obj.setMatrixAt(i, new T.Matrix4().makeTranslation(i * 2 - 1, 0, 0));
scene.add(obj);
if (k === 'mixed') {
  const mark = new T.Mesh(
    new T.PlaneGeometry(0.2, 0.2),
    new T.MeshStandardMaterial({ emissive: 0xffffff }),
  );
  mark.position.z = 1;
  scene.add(mark);
}
if (k === 'depth-target' || k === 'depth-screen') {
  // One continuous opaque surface crosses both green instances. It is
  // nearer on the left and farther away on the right. Neither fixed draw
  // order nor a full-screen overlay can produce the two correct colors.
  const bar = new T.Mesh(
    new T.PlaneGeometry(4.5, 0.6),
    new T.MeshStandardMaterial({ color: 0xff0000, emissive: 0xff0000 }),
  );
  bar.rotation.y = 0.31;
  scene.add(bar);
}
let frames = 0;
r.setAnimationLoop(() => {
  try {
    const off = k !== 'screen' && k !== 'hook' && k !== 'depth-screen' && k !== 'coord-screen';
    if (off) r.setRenderTarget(target);
    r.render(scene, camera);
    const result = {
      frames: ++frames,
      hooks,
      path: r.info.tide?.path,
      customHooks: r.info.tide?.customHooks,
    };
    if (off) {
      r.setRenderTarget(null);
      r.render(output, camera);
    }
    globalThis.__tideReplayProbe = result;
  } catch (e) {
    globalThis.__tideReplayProbe = { error: e.message };
    if (globalThis.__tideHost?.native) throw e;
    r.setAnimationLoop(null);
  }
});
