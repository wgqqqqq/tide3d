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
import {
  motionGeometry,
  motionLayout,
  motionVertex,
  sameWeights,
  snapshotBones,
  snapshotVertices,
} from './motion-poses.js';

function proxy(layout) {
  const [attributes, current, previous] = motionVertex(layout);
  const material = new ShaderMaterial({
    uniforms: {
      previousClipFromLocal: { value: new Matrix4() },
      ...(typeof layout === 'number'
        ? { bones: { value: null }, priorBones: { value: null } }
        : {}),
    },
    vertexShader: `
      ${attributes}
      uniform mat4 previousClipFromLocal;
      varying vec4 motion;
      void main(){
        vec4 p=vec4(position,1.);
        vec4 old=previousClipFromLocal*${previous};
        gl_Position=projectionMatrix*modelViewMatrix*${current};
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
  const mesh = new Mesh(undefined, material);
  mesh.motionLayout = layout;
  if (layout === 'rigid') mesh.geometry = null;
  mesh.frustumCulled = mesh.matrixAutoUpdate = false;
  mesh.layers.enableAll();
  return mesh;
}

function release(draw) {
  if (draw.motionLayout !== 'rigid') draw.geometry.dispose();
  draw.material.dispose();
}

export class ObjectMotion {
  #poses;
  #epoch = 0;
  #previous;
  #pools = new Map();
  #layer = new Scene();
  #target;
  count = 0;
  unsupported = false;

  constructor() {
    this.#layer.matrixWorldAutoUpdate = false;
    this.#layer.background = new Color(0);
  }

  #observe = (object, geometry, side, positions) => {
    const layout = motionLayout(object, positions);
    if (!object.isMesh || object.isInstancedMesh || geometry !== object.geometry || !layout) {
      this.unsupported = true;
      return;
    }
    const position = geometry.attributes.position;
    const index = geometry.index;
    const world = object.matrixWorld;
    const elements = world.__tideMatrixStorage ?? world.elements;
    let pose = this.#poses.get(object);
    if (pose?.layout !== layout) {
      pose = { matrix: new Matrix4(), layout };
      this.#poses.set(object, pose);
    }
    const version = position.data?.version ?? position.version;
    const sameRig = typeof layout !== 'number' || sameWeights(pose, geometry);
    const valid =
      sameRig &&
      pose.rig === object.skeleton &&
      (typeof layout !== 'number' || object.skeleton.bones.length === pose.bones) &&
      pose.epoch === this.#epoch - 1 &&
      pose.position === position &&
      pose.version === version &&
      pose.index === index &&
      pose.indexVersion === index?.version &&
      pose.start === geometry.drawRange.start &&
      pose.count === geometry.drawRange.count;
    const moved = positions
      ? snapshotVertices(pose, positions)
      : typeof layout === 'number' && snapshotBones(pose, object);
    const changed = !valid || moved || !sameMatrix(pose.matrix.elements, 0, elements);
    if (this.#previous && changed) {
      // Alternate active rigs should not recreate pipelines or buffers.
      let pool = this.#pools.get(layout);
      if (!pool) this.#pools.set(layout, (pool = { draws: [], used: 0 }));
      const draw = (pool.draws[pool.used++] ??= proxy(layout));
      this.count++;
      draw.lastUse = this.#epoch;
      draw.geometry = motionGeometry(draw, geometry, pose, moved && valid);
      draw.matrixWorld.fromArray(elements);
      draw.material.side = side;
      const clip = draw.material.uniforms.previousClipFromLocal.value;
      if (valid) clip.multiplyMatrices(this.#previous, pose.matrix);
      else clip.elements.fill(0); // newly visible or changed topology
      this.#layer.add(draw);
    }
    pose.epoch = this.#epoch;
    if (changed) {
      pose.rig = object.skeleton;
      pose.position = position;
      pose.version = version;
      pose.start = geometry.drawRange.start;
      pose.count = geometry.drawRange.count;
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
    if (!previous) {
      this.#resetPoses();
    }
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
      for (const mesh of this.#layer.children)
        if (mesh.motionLayout === 'rigid') mesh.geometry = null;
      this.#layer.clear();
      // Only visible changes keep spare mesh and palette buffers warm.
      // Evict in reverse allocation order after four quiet frames.
      for (const pool of this.#pools.values()) {
        pool.used = 0;
        while (pool.draws.length && pool.draws.at(-1).lastUse <= this.#epoch - 4)
          release(pool.draws.pop());
      }
      if (!temporal && this.#target) this.dispose();
    }
  }

  #resetPoses() {
    for (const pool of this.#pools.values()) for (const draw of pool.draws) release(draw);
    this.#pools.clear();
    this.#poses = undefined;
  }
  dispose() {
    this.#target?.dispose();
    this.#target = undefined;
    this.#resetPoses();
    this.count = 0;
    this.unsupported = false;
  }
}
