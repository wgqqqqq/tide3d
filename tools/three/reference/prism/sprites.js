import { Mesh, MeshBasicMaterial, PlaneGeometry } from 'three/webgpu';

// The port only covers centered, non-rotating sprites and rigid parents.
// Keep the original object as the writer of position, scale and material.
export function sprites(scene, camera, renderer) {
  const entries = [];
  const plane = new PlaneGeometry();
  scene.traverse((object) => {
    if (object.isSprite) entries.push(object);
  });
  const updates = entries.map((sprite) => {
    const { parent, material } = sprite;
    const { map, blending, depthWrite, depthTest } = material;
    const mesh = new Mesh(
      plane,
      new MeshBasicMaterial({ map, blending, depthWrite, depthTest, transparent: true }),
    );
    parent.remove(sprite);
    parent.add(mesh);
    return () => {
      mesh.visible = sprite.visible;
      mesh.position.copy(sprite.position);
      mesh.scale.copy(sprite.scale);
      parent.getWorldQuaternion(mesh.quaternion).invert().multiply(camera.quaternion);
      mesh.material.color.copy(material.color);
      mesh.material.opacity = material.opacity;
    };
  });
  const render = renderer.render.bind(renderer);
  // The window accepts one submission per frame. Wait for the animation
  // loop and fold any synchronous startup draws into its first frame.
  const loop = renderer.setAnimationLoop.bind(renderer);
  let running = false;
  renderer.setAnimationLoop = (fn) => {
    running = !!fn;
    return loop(fn);
  };
  renderer.render = (...args) => {
    if (!running) return;
    for (const update of updates) update();
    return render(...args);
  };
}
