// Previous poses belong to a view. Observe accepted draws in the depth
// camera instead of traversing the application scene or updating its matrices.
import {
  Color,
  HalfFloatType,
  Matrix4,
  Mesh,
  NearestFilter,
  Scene,
  ShaderMaterial,
  WebGLRenderTarget,
} from './three.core.js';
import { observeDraw } from './target-validation.js';
import { sameMatrix } from './scene-guard.js';

function proxy(geometry) {
  const material = new ShaderMaterial({
    uniforms: { previousClipFromLocal: { value: new Matrix4() } },
    vertexShader: `
      uniform mat4 previousClipFromLocal;
      varying vec4 motion;
      void main(){
        vec4 p=vec4(position,1.);
        vec4 old=previousClipFromLocal*p;
        gl_Position=projectionMatrix*modelViewMatrix*p;
        motion=vec4(old.xyw,gl_Position.w);
      }`,
    // Interpolate in homogeneous coordinates, just like the current position.
    // A cleared pixel has zero B. Negative B marks invalid correspondences.
    fragmentShader: `
      varying vec4 motion;
      void main(){
        gl_FragColor=vec4(motion.xy,motion.z>0.?motion.z:-1.,motion.w);
      }`,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = mesh.matrixAutoUpdate = false;
  mesh.layers.enableAll();
  return mesh;
}

export class ObjectMotion {
  #poses;
  #epoch = 0;
  #previous;
  #pool = [];
  #layer = new Scene();
  #target;
  count = 0;
  unsupported = false;

  constructor() {
    this.#layer.matrixWorldAutoUpdate = false;
    this.#layer.background = new Color(0);
  }

  #observe = (object, geometry, side) => {
    if (
      !object.isMesh ||
      object.isInstancedMesh ||
      object.isSkinnedMesh ||
      object.morphTargetInfluences?.length ||
      geometry !== object.geometry
    ) {
      this.unsupported = true;
      return;
    }
    const position = geometry.attributes.position;
    const index = geometry.index;
    const world = object.matrixWorld;
    const elements = world.__tideMatrixStorage ?? world.elements;
    let pose = this.#poses.get(object);
    if (!pose) {
      pose = { matrix: new Matrix4() };
      this.#poses.set(object, pose);
    }
    const valid =
      pose.epoch === this.#epoch - 1 &&
      pose.position === position &&
      pose.version === position.version &&
      pose.index === index &&
      pose.indexVersion === index?.version;
    const changed = !valid || !sameMatrix(pose.matrix.elements, 0, elements);
    if (this.#previous && changed) {
      const i = this.count++;
      const draw = (this.#pool[i] ??= proxy(geometry));
      draw.geometry = geometry;
      draw.matrixWorld.fromArray(elements);
      draw.material.side = side;
      const clip = draw.material.uniforms.previousClipFromLocal.value;
      if (valid) clip.multiplyMatrices(this.#previous, pose.matrix);
      else clip.elements.fill(0); // newly visible or changed topology
      this.#layer.add(draw);
    }
    pose.epoch = this.#epoch;
    if (changed) {
      pose.position = position;
      pose.version = position.version;
      pose.index = index;
      pose.indexVersion = index?.version;
      pose.matrix.fromArray(elements);
    }
  };

  // The epoch is usable only with the previous camera committed by the
  // pipeline. A failed render or a cut always begins with a cold camera.
  capture(renderer, scene, camera, depth, previous, temporal) {
    this.count = 0;
    this.unsupported = false;
    this.#epoch++;
    this.#previous = previous?.clip;
    if (temporal) {
      this.#poses ??= new WeakMap();
      depth[observeDraw] = this.#observe;
    }
    try {
      renderer.setRenderTarget(depth);
      renderer.render(scene, camera);
      if (!this.count || this.unsupported) return null;
      if (!this.#target) {
        this.#target = new WebGLRenderTarget(1, 1, { type: HalfFloatType });
        this.#target.texture.minFilter = this.#target.texture.magFilter = NearestFilter;
      }
      this.#target.setSize(depth.width, depth.height);
      renderer.setRenderTarget(this.#target);
      renderer.render(this.#layer, camera);
      return this.#target.texture;
    } finally {
      depth[observeDraw] = undefined;
      this.#previous = undefined;
      for (const mesh of this.#layer.children) mesh.geometry = null;
      this.#layer.clear();
      if (!temporal && this.#poses) this.dispose();
    }
  }

  dispose() {
    this.#target?.dispose();
    this.#target = undefined;
    for (const mesh of this.#pool) mesh.material.dispose();
    this.#pool.length = 0;
    this.#poses = undefined;
    this.count = 0;
    this.unsupported = false;
  }
}
