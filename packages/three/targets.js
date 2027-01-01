// Choose the render path and collect visible meshes for an offscreen or
// presentation pass. Resource ownership and command tables are renderer-local.
import { instanceSource } from './instances.js';
import { Visibility, canCullObject } from './visibility.js';
import { TransformSync } from './tree.js';
import { renderClock } from './render-stats.js';
import { Camera, Frustum, Matrix4, Object3D, Vector4 } from './three.core.js';
import { sortTargetDraws } from './transparent-order.js';
import { TargetResources } from './target-resources.js';
import { TargetCommands } from './target-commands.js';
import { requireValue } from './target-validation.js';
export { validateTarget } from './target-validation.js';

// Render-path selection is an existence query. Stop at its first witness
// instead of paying for another full JS traversal before native extraction.
// Never retain a witness: parentage, visibility, overrides and sampler
// uniforms can all change without an object or material version change.
const traverseVisible = Object3D.prototype.traverseVisible;
function someVisible(root, test, override) {
  if (root.traverseVisible !== traverseVisible) {
    let found = false;
    root.traverseVisible((o) => { found ||= test(o, override ?? o.material); });
    return found;
  }
  if (root.visible === false) return false;
  if (test(root, override ?? root.material)) return true;
  const children = root.children;
  for (let i = 0; i < children.length; ++i) {
    if (someVisible(children[i], test, override)) return true;
  }
  return false;
}

function sceneMaterial(o, m) {
  return m?.visible && (
    o.isSprite ||
    m.isNodeEffect ||
    m.wireframe ||
    m.envMap?.isCubeTexture ||
    m.clippingPlanes?.length ||
    o.isPoints ||
    o.isLine ||
    (o.isMesh && (o[instanceSource] || (!m.isShaderMaterial && !m.isMeshBasicMaterial)))
  );
}

function samplesAttachment(_o, m) {
  return m?.map?.isRenderTargetTexture ||
    (m?.uniforms && Object.values(m.uniforms).some((u) => u?.value?.isRenderTargetTexture || u?.value?.isDepthTexture));
}

export function requiresScenePass(scene) {
  return !!scene.background?.isTexture || someVisible(scene, sceneMaterial, scene.overrideMaterial);
}
export function readsTarget(scene) {
  return someVisible(scene, samplesAttachment, scene.overrideMaterial);
}

// Internal filter geometry is authored directly in clip coordinates.
// Mixed layers, screen overlays, and arbitrary ShaderMaterial
// keep their normal camera, transform and visibility paths.
const clipFilter = Symbol.for('tide3d.clipFilter');
function privateQuad(scene, camera) {
  const filter = scene[clipFilter];
  const o = filter?.mesh;
  if (o && scene.children.length === 1 && scene.children[0] === o &&
      scene.visible && !scene.overrideMaterial && o.visible && !o.children.length &&
      o.layers.test(camera.layers) && !o.frustumCulled && o.material?.isShaderMaterial &&
      o.material.visible && !o.material.transparent && o.material.version === 0 &&
      o.material.fragmentShader === filter.fragment && o.material.vertexShader === filter.vertex)
    return o;
}

const updateCamera = Camera.prototype.updateMatrixWorld;
const updateObject = Object3D.prototype.updateMatrix;
const { compose, copy, decompose, invert } = Matrix4.prototype;

// Only an ordinary, independent root has a complete local input signature.
// Do not bypass children, custom update methods, pivots or manual matrices.
function updatePassCamera(backend, camera, c) {
  if (camera.parent !== null || !camera.matrixWorldAutoUpdate) return;
  if (
    backend.target_camera &&
    camera.updateMatrixWorld === updateCamera &&
    camera.updateMatrix === updateObject &&
    camera.matrixWorldAutoUpdate === true &&
    camera.matrixAutoUpdate === true &&
    camera.matrixWorldNeedsUpdate === false &&
    camera.pivot === null &&
    camera.children.length === 0 &&
    camera.matrix.compose === compose &&
    camera.matrixWorld.copy === copy &&
    camera.matrixWorld.decompose === decompose &&
    camera.matrixWorldInverse.compose === compose &&
    camera.matrixWorldInverse.copy === copy &&
    camera.matrixWorldInverse.invert === invert
  ) {
    const local = camera.matrix.__tideMatrixStorage ?? camera.matrix.elements;
    const world = camera.matrixWorld.__tideMatrixStorage ?? camera.matrixWorld.elements;
    const inverse = camera.matrixWorldInverse.elements;
    if (Array.isArray(local) && Array.isArray(world) && Array.isArray(inverse)) {
      c.transferCalls++;
      if (backend.target_camera(camera, updateCamera, local, world, inverse)) c.passCameraReuses++;
      return;
    }
  }
  camera.updateMatrixWorld();
}

function passCounters(backend) {
  return {
    worldBatches: 0,
    worldRetained: 0,
    worldResolved: 0,
    worldIndexed: 0,
    worldRebuilds: 0,
    worldClassified: 0,
    worldInstances: 0,
    worldSkipped: 0,
    worldBytes: 0,
    nativePoints: 0,
    sprites: 0,
    nativePointBytes: 0,
    nativeQuadBytes: 0,
    passDraws: 0,
    passCameraReuses: 0,
    passNativeMatrices: 0,
    passFrustumSkips: 0,
    transparentDoublePasses: 0,
    passEdits: 0,
    passBytes: 0,
    passExpandedBytes: 0,
    matrixMs: null,
    batchMs: null,
    syncMs: null,
    submitMs: null,
    renderWorldTests: 0,
    renderWorldEdits: 0,
    renderWorldTransforms: 0,
    renderWorldFallbacks: 0,
    imageUploadBytes: 0,
    nativeCullTests: 0,
    nativeCulled: 0,
    nativeCullBytes: 0,
    canvasUploadBytes: 0,
    nodeSurfaceMeshes: 0,
    nodeProgramMeshes: 0,
    nodeShaderMeshes: 0,
    gpuShaderBatches: 0,
    gpuShaderUpdates: 0,
    packedBatches: 0,
    packedVertices: 0,
    gpuSkins: 0,
    nativeBones: 0,
    nativePoseBytes: 0,
    poseUpdates: 0,
    poseBytes: 0,
    indexUpdates: 0,
    indexBytes: 0,
    nodesVisited: 0,
    extractionPasses: 0,
    extractionReuses: 0,
    extractionCandidates: 0,
    extractionEdits: 0,
    extractionBytes: 0,
    extractionLayerEdits: 0,
    extractionMapped: 0,
    extractionChanges: 0,
    frameCaptured: 0,
    frameTests: 0,
    frameChanges: 0,
    frameCandidateChanges: 0,
    frameLiveChanges: 0,
    frameInputInvalidations: 0,
    frameTopologyInvalidations: 0,
    frameFallbacks: 0,
    frameReused: 0,
    framePreparedBatches: 0,
    framePreparedInstances: 0,
    frameScanned: 0,
    frameBytes: 0,
    materialVariants: 0,
    materialReused: 0,
    simpleMaterials: 0,
    geometryReused: 0,
    materialEdits: 0,
    materialBytes: 0,
    transferCalls: 1,
    transferBytes: 0,
    geometryBytes: 0,
    textureBytes: 0,
    texturePatchUploads: 0,
    texturePatchBytes: 0,
    instanceBytes: 0,
    geometryUploads: 0,
    textureUploads: 0,
    textureReuses: 0,
    culled: 0,
    verticesSaved: 0,
    bakedShaders: 0,
    shaderUpdates: 0,
    customHooks: 0,
    independentEmissiveMaps: 0,
    fragmentAO: 0,
    vertexAO: 0,
    instances: 0,
    visibilityDispatches: 0,
    path: 'ShaderPass',
    adapter: backend.adapter(),
  };
}

export class TargetPasses {
  #tree = new TransformSync();
  #visibility = new Visibility();
  #commands = new TargetCommands();
  #resources;
  #frustum = new Frustum();
  #clip = new Matrix4();
  #sortCenter = new Vector4();
  #samples;
  constructor(backend, samples = 4) {
    this.#samples = samples;
    this.backend = backend;
    requireValue(backend.target_draw, 'this host does not expose target passes');
    this.#resources = new TargetResources(backend);
  }
  dispose() {
    this.#resources.dispose();
    this.resetScreen();
  }
  resetScreen() {
    this.#commands.resetScreen();
  }
  planarSource(texture, target) {
    requireValue(texture?.isRenderTargetTexture && texture.renderTarget !== target,
      'Invalid planar reflection source');
    const id = this.#resources.sample(texture);
    requireValue(id < 2 ** 24, 'Planar reflection handle exceeds exact integer range');
    return id;
  }
  aliasDepth(texture,target) {
    this.#resources.aliasDepth(texture,target);
  }
  attachment(target) {
    return this.#resources.attachment(target).id;
  }
  clear(target, canvas, color) {
    if (!target) this.resetScreen();
    const id = target ? this.attachment(target) : 0;
    return this.backend.target_draw(
      id,
      canvas.width,
      canvas.height,
      new Uint32Array(0),
      new Float32Array([color.r, color.g, color.b, 1]),
    );
  }
  draw(target, scene, camera, canvas, clear, info, mixedObjects = null, preserve = false) {
    const backend = this.backend;
    const c = passCounters(backend);
    // A standalone canvas transfer is a single-sampled fullscreen pass.
    // Mixed shaders share the main camera's depth and color attachments.
    c.samples = (target?.samples ?? (mixedObjects ? this.#samples : 0)) === 4 ? 4 : 1;
    c.alphaToCoverage = 0;
    const attachment = target ? this.#resources.attachment(target, c) : null;
    const id = attachment?.id ?? 0;
    const bg = mixedObjects ? clear : (scene.background ?? clear);
    requireValue(bg?.isColor, 'expected solid clear color');
    const objects = [];
    const clock = renderClock(info);
    const start = clock();
    const quad = !mixedObjects && !preserve && id &&
      (!backend.target_draw_compact || backend.target_draw_clip) && privateQuad(scene, camera);
    if (quad) {
      objects.push({ o: quad, m: quad.material });
      c.matrixMs = start == null ? null : 0;
      c.passFrustumSkips++;
    } else if (mixedObjects) {
      // Reuse the scene traversal and frustum test from the opaque pass.
      this.#clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      for (const { o, m } of mixedObjects) objects.push({ o, m });
    } else {
      Object.assign(c, this.#tree.update(backend, scene));
      c.transferCalls += c.matrixCalls;
      updatePassCamera(backend, camera, c);
      c.matrixMs = start == null ? null : clock() - start;
      const tree = c.matrixNativeScan ? this.#tree.nativeTree(scene) : null;
      const candidates = tree?.cull ? [] : null;
      // Transparent sorting always needs the current clip matrix. Only
      // meshes requesting culling need its six normalized planes.
      this.#clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      let planes = false;
      this.#tree.visit(scene, c, (o) => {
        if (!o.layers.test(camera.layers)) return;
        requireValue(!o.isLine && !o.isPoints && !o.isSprite, 'expected triangle meshes');
        if (!o.isMesh || (o.isInstancedMesh && !o.count)) return;
        const m = scene.overrideMaterial ?? o.material;
        requireValue(
          m && (m.isShaderMaterial || m.isMeshBasicMaterial),
          'unsupported target material ' + m?.type,
        );
        if (!m.visible) return;
        const cull = canCullObject(o);
        if (cull && !planes) {
          this.#frustum.setFromProjectionMatrix(this.#clip);
          planes = true;
        }
        if (candidates) candidates.push(o);
        else if (cull && !this.#frustum.intersectsObject(o)) {
          c.culled++;
          return;
        }
        objects.push({ o, m });
      });
      if (!planes) c.passFrustumSkips++;
      if (candidates && planes) {
        const mask = this.#visibility.test(backend, candidates, this.#frustum, null, c, tree, id);
        let kept = 0;
        for (let i = 0; i < objects.length; i++) {
          const o = candidates[i],
            state = mask?.[i];
          if (state === 2) {
            c.nativeCulled++;
            c.culled++;
          } else if (!state && canCullObject(o) && !this.#frustum.intersectsObject(o)) {
            c.culled++;
          } else objects[kept++] = objects[i];
        }
        objects.length = kept;
      }
    }
    const draws = quad ? objects : sortTargetDraws(objects, this.#clip, this.#sortCenter, c);
    const sorted = clock();
    c.batchMs = start == null ? null : sorted - start - c.matrixMs;
    const pass = {
      backend,
      resources: this.#resources,
      camera,
      canvas,
      bg,
      target,
      attachment,
      clip: !!quad,
      mixed: !!mixedObjects,
      preserve,
    };
    const result = this.#commands.submit(pass, draws, c, clock, sorted);
    if (!result) return;
    c.materialSlots = this.#resources.programCount;
    c.transferBytes =
      c.extractionBytes +
      c.nativeCullBytes +
      (c.matrixBytes ?? 0) +
      c.geometryBytes +
      c.textureBytes +
      c.instanceBytes +
      c.passBytes;
    info.render.frame++;
    info.render.calls = result.calls;
    info.render.triangles = result.triangles;
    info.tide = c;
  }
}
