// This same bundle runs on both hosts. The harness reads pixels separately.
import * as T from '@tide3d/three';

const renderer = new T.WebGLRenderer();
renderer.setSize(500, 150, false);
document.body.appendChild(renderer.domElement);
const scene = new T.Scene();
scene.background = new T.Color(0);
const camera = new T.OrthographicCamera(-1, 9, 1.5, -1.5, 0.1, 20);
camera.position.z = 5;
const group = new T.Group();
scene.add(group);
const geometry = new T.BoxGeometry();
const material = new T.MeshBasicMaterial();
const a = new T.InstancedMesh(geometry, material, 1);
const b = new T.InstancedMesh(geometry, material, 1);
group.add(a, b);
const matrix = new T.Matrix4();
a.setMatrixAt(0, matrix.makeTranslation(8, 0, 0));
a.computeBoundingSphere();
const batch = new T.TransformBatch(({ time, attribute }) => ({
  position: [time.add(attribute('offset')), 0, 0],
}));
batch.bind(a, { offset: 0 }).bind(b, { offset: 2 });
const objects = [a, b];
const local = () => objects.map((mesh) => mesh.getMatrixAt(0, matrix).elements[12]);
function hit(x) {
  const ray = new T.Raycaster(new T.Vector3(x, 0, 5), new T.Vector3(0, 0, -1));
  const first = ray.intersectObject(group)[0];
  return first ? objects.indexOf(first.object) : -1;
}
const steps = ['initial', 'move', 'repeat', 'parent', 'rewind', 'unbind', 'dispose', 'manual'];
let frame = 0;
renderer.setAnimationLoop(() => {
  const capture = steps[frame++];
  if (capture === 'move') batch.time = 4;
  if (capture === 'parent') group.position.x = 2;
  if (capture === 'rewind') batch.time = 0;
  if (capture === 'unbind') {
    batch.unbind(a);
    group.position.x = 0;
    batch.time = 4;
  }
  if (capture === 'dispose') batch.dispose();
  if (capture === 'manual') {
    a.setMatrixAt(0, matrix.makeTranslation(4, 0, 0));
    a.instanceMatrix.needsUpdate = true;
    a.computeBoundingSphere();
  }
  const before = local();
  renderer.render(scene, capture === 'repeat' ? camera.clone() : camera);
  const { boundInstances, boundBatches, instanceBytes } = renderer.info.tide;
  const done = frame === steps.length;
  globalThis.__tideReplayProbe = {
    capture,
    done,
    before,
    after: local(),
    hits: [0, 2, 4, 6, 8].map(hit),
    boundInstances,
    boundBatches,
    instanceBytes,
  };
  if (done) renderer.setAnimationLoop(null);
});
