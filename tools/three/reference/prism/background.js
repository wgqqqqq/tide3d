import { Mesh, MeshBasicMaterial, PlaneGeometry } from 'three/webgpu';

// A static UV background for the sealed orthographic trials. This is an
// extra porting cost. Keep its texture and draw it behind the scene.
export function background(scene, camera) {
  if (!camera.isOrthographicCamera || !scene.background?.isCanvasTexture)
    throw Error('Expected an orthographic view with a canvas background');
  const { left, right, top, bottom, far } = camera;
  const plate = new Mesh(
    new PlaneGeometry(right - left, top - bottom),
    new MeshBasicMaterial({ map: scene.background, depthWrite: false }),
  );
  plate.position.set((left + right) / 2, (top + bottom) / 2, -far + 0.01);
  plate.renderOrder = -1;
  camera.add(plate);
  scene.background = null;
}
