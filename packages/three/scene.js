// The host keeps ownership of its graph, raycaster, controls and animation.
// Only versioned vertex data and changed instance streams cross the Wasm boundary.
import {
  LinearToneMapping,
  ReinhardToneMapping,
  BackSide,
  DoubleSide,
  FrontSide,
  Frustum,
  Matrix4,
  Vector4,
} from './three.core.js';
import { cameraLayout, observeDraw } from './target-validation.js';
import { groupInstances, InstanceRuns, instanceSource } from './instances.js';
import { TransformSync } from './tree.js';
import { readDrawStats, renderClock } from './render-stats.js';
import { hasPose } from './skin.js';
import { instancePalette } from './instance-nodes.js';
import { bakeShader } from './shaders.js';
import { geometry, sync } from './scene-geometry.js';
import { sceneGuard, sameMatrix } from './scene-guard.js';
import { Images, SurfaceImages, pixels } from './scene-images.js';
import { intersects, sceneView } from './scene-lights.js';
import {
  basicCube,
  clippingRow,
  describeMaterial,
  materialView,
  activeAO,
  fragmentAO,
  materialRow,
  SceneMaterials,
} from './scene-materials.js';
import { fail, none, unchanged, SceneResources } from './scene-resources.js';
import { skyMesh } from './sky.js';
import { FrameSchedule, replaySpan } from './scene-frame.js';
import { WorldDraws } from './scene-draws.js';
import { MeshMembership } from './scene-membership.js';
import { Visibility, canCullObject } from './visibility.js';
import { expandPrimitive, lineList, quads, spriteMesh, wireframeGeometry } from './primitives.js';

import { order, sortDepth, groupOrder, doublePass, reversesWinding } from './transparent-order.js';

// An externally held target must not keep a discarded renderer or its world
// alive. Native scene selection already requires WeakRef support.
function onTargetDispose(owner) {
  return () => owner.deref()?.invalidateSnapshot();
}

export class SceneSync {
  #visibility = new Visibility();
  #members = new MeshMembership();
  #instances = new InstanceRuns();
  #world = new WorldDraws();
  #frames = new FrameSchedule();
  #materialKeys = [];
  #materials = new SceneMaterials();
  #materialPass = 0;
  #nodeEpoch;
  #materialEdits = none;
  #committed;
  #snapshot;
  #frameTarget;
  #cameraTable;
  #targetDisposed;
  #resetFrames() {
    this.#frameTarget?.[0].removeEventListener('dispose', this.#targetDisposed);
    this.#frameTarget = undefined;
    this.#cameraTable = undefined;
    this.#frames.reset();
  }
  invalidateSnapshot(shaderOnly = false) {
    // TargetPasses owns separate commands and transforms. It doesn't
    // replace the last colour camera's mesh batches.
    if (!shaderOnly || !this.#frameTarget) this.#resetFrames();
    this.#snapshot?.guard?.release();
    this.#snapshot = undefined;
  }
  #edits(count) {
    return count ? this.#materialEdits.subarray(0, 9 * count) : none;
  }

  // Only the eight-word lighting rows are retained. View extensions, lights,
  // shadows and transparency order are always encoded for the current draw.
  #submitCamera(backend, target, view, entries, counters) {
    const count = entries.length;
    const base = this.#cameraTable?.revision;
    this.#cameraTable = undefined;
    let revision = 0;
    if (base && 9 * counters.materialEdits < 8 * count) {
      const packet = this.#edits(counters.materialEdits);
      revision = backend.target_scene_materials(target, view, base, count, packet);
      counters.materialBytes = packet.byteLength;
      if (revision === 0) {
        // A stale revision was rejected before drawing. Account for both
        // crossings and repair using the already classified rows.
        counters.transferCalls++;
        counters.transferBytes += view.byteLength;
      }
    } else counters.materialEdits = 0;
    if (revision === 0) {
      const table = new Float32Array(8 * count);
      for (let i = 0; i < count; i++) table.set(entries[i].row, 8 * i);
      revision = backend.target_scene_materials(target, view, 0, count, table);
      counters.materialBytes += table.byteLength;
      counters.materialEdits += count;
    }
    if (revision && this.#frameTarget) this.#cameraTable = { revision, entries };
    return revision;
  }

  // A fixed scene may still have live simulation batches. Keep the selected
  // draw list, camera packet and material table, never a copy of the poses.
  #replay(plan, info, clock) {
    const { backend, streams, width, height, view, palette, slots } = plan;
    const counters = { ...plan.idle };
    const start = clock();
    let bytes = 0;
    for (const batch of streams) bytes += sync(backend, batch, batch.slot, counters);
    this.#resources.sweep(plan.sceneId, 0, ++this.#materialPass, counters);
    const synced = clock();
    this.#committed = null;
    let accepted;
    if (plan.ticket !== undefined) {
      accepted = backend.render_retained(plan.ticket);
      if (accepted) {
        counters.transferBytes -= view.byteLength;
      } else {
        // A different renderer submitted in between. Restore both halves.
        accepted = backend.render(width, height, view, palette);
        if (accepted) {
          plan.ticket = plan.committed.ticket = backend.retained_view();
          counters.transferCalls++;
          counters.materialEdits = slots;
          counters.materialBytes = palette.byteLength;
          counters.transferBytes += palette.byteLength;
        }
      }
    } else
      accepted = backend.render_materials
        ? backend.render_materials(view, slots, none)
        : backend.render(width, height, view, palette);
    if (!accepted) return;
    const submitted = clock();
    if (backend.render_materials) this.#committed = plan.committed;
    this.#snapshot = plan;
    info.render.frame++;
    readDrawStats(backend, info.render, counters);
    info.render.triangles = plan.triangles;
    counters.instanceBytes = bytes;
    counters.matrixMs = counters.batchMs = start == null ? null : 0;
    counters.syncMs = start == null ? null : synced - start;
    counters.submitMs = start == null ? null : submitted - synced;
    info.tide = counters;
  }
  #tree = new TransformSync();
  #images = new Images();
  #surfaces = new SurfaceImages();
  #resources = new SceneResources(this.#surfaces, () => this.invalidateSnapshot());
  #frustum = new Frustum();
  #clip = new Matrix4();
  #sortCenter = new Vector4();
  #closed = false;

  dispose() {
    if (this.#closed) return;
    this.#closed = true;
    this.invalidateSnapshot();
    this.#committed = null;
    this.#resources.dispose();
  }

  draw(...args) {
    // Keep old subscriptions alive during re-extraction so common resources
    // only exchange tokens. Release even if submission fails or throws.
    if (this.#closed || this.#resources.drawing)
      throw Error('Inactive or reentrant scene submission');
    const previous = this.#snapshot?.guard;
    this.#resources.drawing = true;
    try {
      return this.#draw(...args);
    } catch (error) {
      this.#resetFrames();
      this.#resources.abort();
      throw error;
    } finally {
      this.#instances.reset();
      this.#world.reset();
      this.#resources.drawing = false;
      if (previous && previous !== this.#snapshot?.guard) previous.release();
      this.#resources.flush();
    }
  }

  #draw(
    backend,
    scene,
    camera,
    width,
    height,
    background,
    info,
    shadowMap,
    diagnostics = false,
    exposure = null,
    target = 0,
    unsupportedPrimitives = 'error',
    overlay = null,
    layer = null,
    revision = undefined,
    pixelRatio = 1,
    displayLayer = false,
    renderer = null,
    planarSource = 0,
  ) {
    const custom = [];
    // Older direct SceneSync clients do not supply a renderer and use the 4x packet.
    const samples = (renderer?.currentSamples ?? 4) === 4 ? 4 : 1;
    const transmissionScale = renderer?.transmissionResolutionScale ?? 1;
    const stamp = globalThis.performance?.now() ?? Date.now();
    this.#nodeEpoch ??= stamp;
    const direct = renderer?.tideDirectPipeline?.tideNodeSurface((stamp - this.#nodeEpoch) / 1000);
    if (direct && (target || scene.background?.isTexture))
      fail('DirectRenderPipeline requires canvas output and a solid or clear background');
    const diagnostic = diagnostics ? { skipped: 0, simplified: 0 } : null;
    const shadows = shadowMap?.enabled === true;
    if (!scene?.isObject3D || !camera?.isCamera) fail('render expects an Object3D and Camera');
    const clock = renderClock(info);
    const start = clock();
    const last = this.#snapshot;
    this.#snapshot = undefined;
    const eligible =
      !direct &&
      !renderer?.clippingPlanes?.length &&
      !renderer?.localClippingEnabled &&
      !renderer?.lighting?.isDynamicLighting &&
      revision !== undefined &&
      !target &&
      !diagnostic &&
      !overlay?.children.length &&
      camera.parent === null &&
      !scene.overrideMaterial;
    if (eligible && camera.matrixWorldAutoUpdate) camera.updateMatrixWorld();
    const fast =
      eligible &&
      !!backend.createTransformTree &&
      globalThis.__tideRetainedV30 !== true &&
      globalThis.__tideRetainedScan !== true;
    // Compare camera matrices in place. The scalar key is shared by both
    // paths so adding another dependency cannot invalidate matrix offsets.
    const key = eligible
      ? [
          backend,
          scene,
          camera,
          revision,
          revision === null && globalThis.__tideRetainedScan === true,
          width,
          height,
          background,
          exposure,
          samples,
          transmissionScale,
          shadows,
          shadowMap?.type,
          unsupportedPrimitives,
          !!layer,
          camera.layers.mask,
          camera.coordinateSystem,
        ]
      : null;
    if (key && !fast)
      key.push(
        ...camera.matrixWorld.elements,
        ...camera.projectionMatrix.elements,
        ...camera.matrixWorldInverse.elements,
      );
    if (
      (!last?.guard || last.guard.ordered()) &&
      key &&
      last &&
      fast === last.fast &&
      unchanged(last.key, key) &&
      (!fast ||
        (sameMatrix(last.world, 0, camera.matrixWorld.elements) &&
          sameMatrix(last.projection, 0, camera.projectionMatrix.elements) &&
          sameMatrix(last.inverse, 0, camera.matrixWorldInverse.elements))) &&
      (!last.guard || last.guard.valid()) &&
      // Both the binding symbol and count are part of the automatic guard.
      ((fast && last.guard) ||
        last.bindings.every(
          ([mesh, source, n]) => mesh[instanceSource] === source && mesh.count === n,
        ))
    ) {
      return this.#replay(last, info, clock);
    }
    const matrix = this.#tree.update(backend, scene);
    if (!eligible && camera.parent === null && camera.matrixWorldAutoUpdate)
      camera.updateMatrixWorld();

    const matrixMs = start == null ? null : clock() - start;
    const pass = ++this.#materialPass;
    const slots = new Map(),
      entries = [],
      palette = [];
    const counters = {
      ...matrix,
      matrixMs,
      cameraTarget: target,
      samples,
      alphaToCoverage: 0,
      skippedShaderPrimitives: 0,
      materialVariants: 0,
      sharedMaterialChecks: 0,
      membershipHits: 0,
      membershipChecks: 0,
      materialReused: 0,
      simpleMaterials: 0,
      geometryReused: 0,
      worldRetained: 0,
      worldResolved: 0,
      worldIndexed: 0,
      worldRebuilds: 0,
      worldClassified: 0,
      materialEdits: 0,
      materialBytes: 0,
      viewNative: 0,
      shadowReuses: 0,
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
      transferCalls: matrix.matrixCalls,
      transferBytes: matrix.matrixBytes,
      boundBatches: 0,
      boundInstances: 0,
      regionBatches: 0,
      regionInstances: 0,
      geometryBytes: 0,
      geometryCacheHits: 0,
      geometryCacheEvictions: 0,
      packedBatches: 0,
      packedVertices: 0,
      gpuSkins: 0,
      nativeBones: 0,
      nativePoseBytes: 0,
      poseUpdates: 0,
      poseBytes: 0,
      indexUpdates: 0,
      indexBytes: 0,
      culled: 0,
      renderWorldTests: 0,
      renderWorldEdits: 0,
      renderWorldTransforms: 0,
      renderWorldFallbacks: 0,
      imageUploadBytes: 0,
      worldBatches: 0,
      worldInstances: 0,
      worldSkipped: 0,
      worldBytes: 0,
      worldPatchRows: 0,
      nativePoints: 0,
      nativeQuadBytes: 0,
      nativePointBytes: 0,
      passDraws: 0,
      passEdits: 0,
      passBytes: 0,
      passExpandedBytes: 0,
      nativeCullTests: 0,
      nativeCulled: 0,
      nativeCullBytes: 0,
      verticesSaved: 0,
      surfaceBatches: 0,
      surfaceEdits: 0,
      pendingSurfaceMaps: 0,
      textureUploads: 0,
      texturePatchUploads: 0,
      texturePatchBytes: 0,
      textureBytes: 0,
      canvasUploadBytes: 0,
      textureReuses: 0,
      nodeSurfaceMeshes: 0,
      nodeProgramMeshes: 0,
      nodeShaderMeshes: 0,
      gpuShaderBatches: 0,
      gpuShaderUpdates: 0,
      bakedShaders: 0,
      shaderUpdates: 0,
      customHooks: 0,
      expandedPoints: 0,
      sprites: 0,
      expandedSegments: 0,
      physicalApproximations: 0,
      transmissionBatches: 0,
      transparentDoublePasses: 0,
      transmissionLayers: 0,
      environmentApproximations: 0,
      environmentMap: 'none',
      environmentIntensity: 0,
      environmentBakes: 0,
      environmentCacheHits: 0,
      independentEmissiveMaps: 0,
      fragmentAO: 0,
      vertexAO: 0,
    };
    const tree = matrix.matrixNativeScan ? this.#tree.nativeTree(scene) : null;
    const collection = tree && !backend.includeInvisible
      ? this.#tree.collect(scene, camera, counters)
      : null;
    const { lights = [], objects = [] } = collection ?? {};
    let daylight = collection?.daylight;
    if (!collection) this.#tree.visit(scene, counters, (object) => {
      if (!object.layers.test(camera.layers)) return;
      if (object.isSky && object.tideAtmosphere) {
        if (daylight) fail('Only one procedural sky may be visible per camera');
        daylight = object;
      } else if (object.isLight) lights.push(object);
      else if (object.isMesh || object.isLine || object.isPoints || object.isSprite)
        objects.push(object);
    });
    // During opt-in warmup, include dormant geometry without flipping live
    // visibility or enabling a hidden light rig. Actual draws still cull.
    if (backend.includeInvisible) {
      const seen = new Set(objects);
      scene.traverse((o) => {
        if (!seen.has(o) && o.layers.test(camera.layers) && !o.isSky &&
            (o.isMesh || o.isLine || o.isPoints || o.isSprite)) objects.push(o);
      });
    }
    const outputTarget = target ? renderer?.getRenderTarget?.() : null;
    const layout = cameraLayout(outputTarget);
    const ordinary =
      !diagnostic && !direct && !scene.overrideMaterial &&
      !renderer?.localClippingEnabled && !renderer?.clippingPlanes?.length;
    const incremental = ordinary && !target;
    const candidates = ordinary && collection && tree.matchesFrame && !matrix.matrixFallbacks;
    // A camera can retain its material table without a native transform
    // tree. Mesh spans still require the tree and guarded ordinary draws.
    const retainRows = target && ordinary && backend.target_scene_materials &&
      typeof WeakRef === 'function';
    const frameTarget =
      (candidates || retainRows) && target && !displayLayer && !layout &&
      outputTarget?.isWebGLRenderTarget && outputTarget.texture?.isRenderTargetTexture &&
      Object.isExtensible(outputTarget) && typeof outputTarget.addEventListener === 'function' &&
      typeof outputTarget.removeEventListener === 'function' &&
      !outputTarget[observeDraw] && !outputTarget.opaqueOnly && !outputTarget.shadeBackground
        ? [
            outputTarget, target, outputTarget.texture, outputTarget.texture.version,
            backend, scene, camera, camera.layers.mask, camera.coordinateSystem,
            width, height, samples, outputTarget.depthBuffer,
          ]
        : undefined;
    if (frameTarget ? !unchanged(this.#frameTarget, frameTarget) : this.#frameTarget) {
      this.#resetFrames();
      if (frameTarget) {
        this.#frameTarget = frameTarget;
        this.#targetDisposed ??= onTargetDispose(new WeakRef(this));
        outputTarget.addEventListener('dispose', this.#targetDisposed);
      }
    }
    const cameraTable = retainRows && frameTarget;
    const previous = cameraTable
      ? this.#cameraTable?.entries
      : !target &&
          backend.render_materials &&
          this.#committed?.backend === backend &&
          (this.#committed.ticket === undefined || this.#committed.ticket === backend.retained_view())
        ? this.#committed.entries
        : null;
    const plan = this.#frames.begin(
      candidates && (!target || frameTarget) ? objects : null,
      shadows, exposure, !!layer, collection?.topology, collection, counters,
    );
    const collected = info?.measurePhases ? clock() : null;
    const materialRows = [];
    clippingRow(renderer?.clippingPlanes, materialRows);
    let { view, shadowVolume, cubeSky } = sceneView(
      this.#resources,
      backend,
      scene,
      camera,
      background,
      lights,
      shadows,
      plan?.probes ?? objects,
      fast,
      counters,
      renderer?.lighting?.isDynamicLighting === true,
      this.#clip,
      this.#frustum,
    );
    // The WebGL nodes handler builds node materials only. Scene-level
    // background nodes are a WebGPU renderer feature in r188.
    if (
      renderer?.isWebGPURenderer &&
      scene.backgroundNode != null &&
      !renderer.getRenderTarget?.()?.shadeBackground
    ) {
      const node = scene.backgroundNode;
      if (node.op !== 'uniform' || !node.value?.isColor || scene.background?.isTexture)
        fail('backgroundNode requires a color uniform and no background texture');
      view[19] = node.value.getHex();
    }
    if (planarSource && view[33] <= -4096)
      fail('Planar reflection and SpotLight.map share a texture slot');
    const beforeOutput = view.length;
    // A WebGL screen layer is an RGBA8 canvas substitute. It uses the
    // canvas transfer, fog and blend space before the final layer resolve.
    if (target && !displayLayer) view.push(-4, layout);
    else if (exposure !== null) {
      if (exposure < 0) view.push(-3, -1 - exposure);
      else if (renderer?.toneMapping === LinearToneMapping) view.push(-6, exposure);
      else if (renderer?.toneMapping === ReinhardToneMapping) view.push(-7, exposure);
      else view.push(-2, exposure);
    }
    // The optional trailer follows the output transform and precedes draw order.
    if (samples === 1) view.push(-5, 1);
    const frustum = this.#frustum;
    if (!counters.viewNative)
      frustum.setFromProjectionMatrix(
        this.#clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
        camera.coordinateSystem,
      );
    const replay = this.#frames.validate(plan, tree, frustum, shadowVolume, counters);
    const visible = replay
      ? plan.mask
      : backend.includeInvisible
        ? null
        : this.#visibility.test(backend, objects, frustum, shadowVolume, counters, tree);
    const tested = info?.measurePhases ? clock() : null;
    // Separate overlay extraction, shared surface submission. Never insert
    // screen meshes in the world's visibility index or its instance packets.
    const solid = direct && (scene.backgroundNode?.value ?? scene.background);
    const sky = skyMesh(scene, camera, exposure, daylight, cubeSky, renderer?.toneMapping, solid);
    if (daylight) materialRows.push(16777240, 0, ...daylight.tideAtmosphere());
    const extraObjects = sky ? [sky] : [];
    const worldCount = objects.length + extraObjects.length;
    if (overlay?.children.length) {
      overlay.updateMatrixWorld();
      overlay.traverseVisible((mesh) => {
        if (mesh.isMesh && mesh.layers.test(camera.layers)) extraObjects.push(mesh);
      });
    }
    const drawCount = objects.length + extraObjects.length;
    counters.overlayMeshes = drawCount - worldCount;
    const startOrder = view.length;
    const sortSources = [];
    let programs;
    const addSlot = (entry, style) => {
      const slot = slots.size;
      if (slot >= 255) fail('at most 255 visible material variants per frame');
      slots.set(style, slot);
      // materialRow replaces the entry when any of its eight values changes.
      if (cameraTable || (!target && backend.render_materials)) entries.push(entry);
      // A retained view may have to repair a stale host ticket after
      // sparse edits. Keep its complete palette locally for that case.
      if (!cameraTable && (!previous || (fast && backend.render_retained))) palette.push(...entry.row);
      if (!previous) {
        counters.materialEdits++;
      } else if (previous[slot]?.style !== entry.style) {
        const offset = 9 * counters.materialEdits++;
        if (offset + 9 > this.#materialEdits.length) {
          const dst = new Float32Array(Math.max(72, offset * 2));
          dst.set(this.#materialEdits);
          this.#materialEdits = dst;
        }
        this.#materialEdits[offset] = slot;
        this.#materialEdits.set(entry.row, offset + 1);
      }
      return slot;
    };
    // FrameSchedule admits only ordinary untextured rows with no coverage,
    // clipping, programs or special outputs. Live and guarded rows still
    // share the same first-occurrence order for this particular view.
    // Slots only grow within a draw. Nearby guarded batches often share a
    // material even when they use distinct geometry or interleave live rows.
    let recentStyle, recentSlot;
    const registerGuarded = (entry) => {
      const style = entry.style;
      if (recentStyle === style && recentSlot !== undefined) return recentSlot;
      recentStyle = style;
      return (recentSlot = slots.get(style) ?? addSlot(entry, style));
    };
    const register = (entry, m, local, extra) => {
      // Keep local plane coefficients out of the batch key so moving a
      // plane only updates the view, never geometry or instance data.
      const coverage =
        (m.alphaToCoverage && samples === 4 ? 1 : 0) |
        // Bit 2 without a circle selects the node-material fog stage.
        (m[Symbol.for('tide3d.circleCoverage')] ??
          (scene.fog && (m.isNodeMaterial || direct) && m.fog !== false ? 4 : 0)) |
        (m[lineList] || m.wireframe ? 8 : 0);
      // A tint is per-instance. Identical cube controls can share one
      // material slot even when hundreds of Basic materials have distinct colors.
      const cube = !local && basicCube(m) && !coverage && !m.tideProgram;
      const style = cube
        ? entry.style +
          ':cube:' +
          [
            m.envMap.id,
            m.envMap.mapping,
            m.reflectivity,
            m.refractionRatio,
            m.combine,
            m.envMapRotation?.x,
            m.envMapRotation?.y,
            m.envMapRotation?.z,
          ].join(':')
        : extra || coverage || m.tideProgram
          ? entry.style + ':' + m.id
          : entry.style;
      entry.batchStyle = style;
      let slot = slots.get(style);
      if (slot === undefined) {
        slot = addSlot(entry, style);
        if (coverage) materialRows.push(16777230, slot, coverage, 0, 0, 0);
        if (extra)
          materialView(m, slot, local, materialRows, counters.environmentMap === 'pending');
        const code = m.tideProgram ?? direct?.tideProgram;
        if (code) {
          programs ??= new Map();
          const shared = programs.get(code);
          if (shared === undefined) {
            const after = direct?.tideOutputCount ?? m.tideOutputCount;
            const before = m.tideProgram ? code.length / 6 - m.tideOutputCount : 0;
            materialRows.push(16777238, slot, before, after, 0, 0, ...code);
            if (m.tideProgram && direct) materialRows.push(...direct.tideProgram);
            programs.set(code, slot);
          } else {
            materialRows.push(16777238, slot, 0, 0, shared, 1);
          }
        }
      }
      return slot;
    };
    // Lifetime is exactly one draw. Material.version misses direct edits
    // and texture changes. Never carry these results across cameras/passes.
    const surfaces = new Map();

    let nodeSurfaces, groups;
    for (let index = 0; index < drawCount; index++) {
      const span = replay && plan.spans[index];
      if (span) {
        index += replaySpan(span, this.#resources, registerGuarded, pass, counters) - 1;
        continue;
      }
      if (index < objects.length) counters.frameScanned++;
      let object = index < objects.length ? objects[index] : extraObjects[index - objects.length];
      const original = object;
      const screen = index >= worldCount;
      const state = screen || sky === object ? 1 : visible?.[index];
      // Re-entering members need the resolved batch for the next replay.
      const patch = replay && state === 1 && index < objects.length;
      const override = screen || sky === object ? null : scene.overrideMaterial;
      if (state === 2) {
        counters.nativeCulled++;
        counters.culled++;
        continue;
      }
      if (!diagnostic && object.isSprite) {
        const instanced = object.material?.[Symbol.for('tide3d.spriteInstances')];
        object = instanced
          ? instanced.call(object.material, object, camera)
          : spriteMesh(object, camera);
        if (!object) continue;
      } else if (!diagnostic && (object.isPoints || object.isLine)) {
        if (unsupportedPrimitives === 'skip' && object.material?.isShaderMaterial) {
          counters.skippedShaderPrimitives++;
          continue;
        }
        object = expandPrimitive(
          object,
          camera,
          width,
          height,
          counters,
          override ? null : backend,
          pixelRatio,
        );
        if (!object) continue;
      }
      if (!object.isMesh) {
        if (diagnostic) {
          diagnostic.skipped++;
          continue;
        }
        fail('unsupported drawable ' + object.type);
      }
      if (object.isBatchedMesh || (object.isInstancedMesh && object.morphTexture))
        fail('batched meshes and instanced morph targets are unsupported');
      let m = override ?? object.material;
      // Sampled opaque attachments exclude overlays and non-writing skies.
      // An ordinary color-depth pass still requires a fully opaque scene.
      if (outputTarget?.castersOnly && !object.castShadow) continue;
      if (outputTarget?.opaqueOnly && (m.transparent || (layout && m.depthWrite === false))) continue;
      let g = object.geometry,
        baked;
      if (
        object[instanceSource] &&
        (object[instanceSource].count !== object.count ||
          m?.isShaderMaterial ||
          m?.isInstanceNodeMaterial)
      )
        fail('Bound instances require a standard material and ownership of the instance count');
      if (object.isInstancedMesh && object.count === 0) continue;
      if (!g.attributes.position && !object[quads]) continue;
      // Coarse CPU rejection precedes costly material work and uploads.
      // Preserve off-camera shadow casters and deformed meshes. Bound GPU
      // instance streams keep their GPU visibility path; unbound InstancedMesh
      // (including StaticCluster HLOD proxies) culls when boundingSphere is set.
      if (
        !state &&
        !backend.includeInvisible &&
        canCullObject(object) &&
        !hasPose(object) &&
        !intersects(frustum, object, fast) &&
        !(object.castShadow && shadowVolume?.intersectsObject(object))
      ) {
        counters.culled++;
        continue;
      }
      if (diagnostic) {
        if (
          !m.visible ||
          !m.color ||
          m.isShaderMaterial ||
          m.transparent ||
          m.alphaTest ||
          m.side === 1 ||
          m.depthTest === false ||
          m.depthWrite === false
        ) {
          diagnostic.skipped++;
          continue;
        }
        // Position, instance transforms, normals and vertex tints still come
        // from the app. Ignore all maps and shader hooks in this pass.
        diagnostic.simplified++;
        m = {
          diagnostic: true,
          visible: true,
          color: m.color,
          opacity: 1,
          emissive: m.emissive,
          emissiveIntensity: m.emissiveIntensity,
          vertexColors: m.vertexColors && object.geometry.attributes.color?.itemSize === 3,
          isMeshBasicMaterial: m.isMeshBasicMaterial,
          isMeshLambertMaterial: !m.isMeshBasicMaterial,
        };
      }
      if (Array.isArray(m)) fail('material groups are not supported');

      if (!m.visible) continue;
      const member = incremental && !screen && original === object && object !== sky && !object.isInstancedMesh;
      if (member) {
        counters.membershipChecks++;
        if (!patch && this.#members.append(object, m, g, shadows, this.#resources.batches, pass)) {
          counters.membershipHits++;
          counters.sharedMaterialChecks++;
          continue;
        }
      }
      if (original.isSprite) counters.sprites++;
      const strict = layer && !diagnostic;
      let nodeTint = false;
      if (
        direct &&
        (m.isShaderMaterial ||
          m.outputNode ||
          m.transmission > 0 ||
          m.isMeshNormalMaterial ||
          basicCube(m))
      )
        fail(
          'DirectRenderPipeline cannot combine with custom output, transmission or cube effects',
        );
      if (m.isNodeEffect && !m.isInstanceNodeMaterial && m.tideNodeShader) {
        if (!strict) fail('Node material graphs require the native shader path');
        const elapsed = (stamp - this.#nodeEpoch) / 1000;
        nodeSurfaces ??= new Map();
        if (!nodeSurfaces.has(m))
          nodeSurfaces.set(
            m,
            m.tideNodeSurface(elapsed, !!renderer?.nodesHandler && !renderer.isWebGPURenderer),
          );
        const surface = nodeSurfaces.get(m);
        // A straight-line Phong shader avoids an interpreter loop when
        // neither the scene lighting nor coverage needs the shared pipeline.
        const directPhong =
          surface?.tideProgram &&
          !direct &&
          !surface.requiresProgram &&
          m.isMeshPhongMaterial &&
          !shadows &&
          !surface.map &&
          !m.alphaMap &&
          !m.specularMap &&
          !m.emissiveMap &&
          !m.normalMap &&
          !m.normalNode &&
          !m.envMap &&
          !m.alphaToCoverage &&
          !m.vertexColors &&
          !m.clippingPlanes?.length &&
          !renderer?.clippingPlanes?.length &&
          !scene.fog &&
          lights.every((l) => l.isAmbientLight || l.isDirectionalLight || l.isPointLight);
        if (surface && !directPhong) {
          counters.nodeSurfaceMeshes++;
          if (!direct && surface.tideProgram) counters.nodeProgramMeshes++;
          nodeTint = !!m.colorNode;
          m = surface;
        } else {
          if (direct || m.positionNode || m.worldNormalNode || m.emissiveNode ||
              m.directGainNode || m.indirectGainNode || m.planarReflectionNode ||
              m.receivedShadowPositionNode || m.isMeshPhysicalMaterial)
            fail('This node graph requires a supported surface program');
          const needsShadows =
            shadows && (object.castShadow || (object.receiveShadow && !m.isMeshBasicMaterial));
          const needsEnvironment = m.envMap || (m.isMeshStandardMaterial && scene.environment);
          if (needsShadows || needsEnvironment)
            fail(
              describeMaterial(object, m, target) +
                'This node graph cannot use ' +
                (needsShadows ? 'shadows' : 'environment lighting') +
                '. Use supported Standard or Phong expressions with UV0 maps.',
            );
          // A custom shader reads the mesh's CPU instance arrays. Reject
          // before handing it the draw or retiring the producer's binding.
          if (object[instanceSource]) fail('Bound instances require a standard material');
          counters.nodeShaderMeshes++;
          m = m.tideNodeShader(lights, elapsed);
        }
      }
      if (
        layout &&
        (m.transparent ||
          (m.alphaToCoverage && samples === 4) ||
          m.isShaderMaterial ||
          m.depthWrite === false ||
          m.depthTest === false)
      )
        fail('Linear depth postprocessing requires opaque, depth-writing scene materials');
      if (direct) counters.nodeProgramMeshes++;
      let surface = surfaces.get(m);
      const shared = surface !== undefined;
      const simple = !shared && this.#materials.simple(m, strict);
      const solid = simple && tree && incremental && original === object && object !== sky &&
        !screen && !object[quads] && !object[instanceSource]?.merge && !m[lineList] &&
        !m[Symbol.for('tide3d.circleCoverage')];
      if (simple) {
        surfaces.set(m, (surface = false));
        counters.simpleMaterials++;
        if (solid && !patch && this.#members.classify(object, m, g, shadows, exposure, pass, this.#resources, register)) {
          counters.worldClassified++;
          counters.materialVariants++;
          counters.materialReused++;
          continue;
        }
      } else if (!shared) this.#materials.validate(object, m, scene, backend, info, target, strict);
      const local =
        renderer?.localClippingEnabled && m.clippingPlanes?.length ? m.clippingPlanes : null;
      const extra = !!(local || basicCube(m) || m.isMeshNormalMaterial);
      if (strict && m.isShaderMaterial) {
        if (local || renderer?.clippingPlanes?.length)
          fail('Custom ShaderMaterial clipping requires explicit shader code');
        custom.push({ o: object, m });
        continue;
      }
      if (m.isShaderMaterial) {
        baked = bakeShader(object, m, camera, pixels, backend);
        if (baked.reason) fail('unsupported material ' + m.type + ': ' + baked.reason);
        g = baked.geometry;
        m = baked.material;
        if (!baked.shade) counters.bakedShaders++;
        if (baked.updated) counters.shaderUpdates++;
      }
      if (surface === undefined) {
        surface = this.#materials.surface(object, m, scene, backend, info, target, counters);
        if (!baked && this.#materials.shareable(m)) surfaces.set(m, surface);
      } else if (shared) counters.sharedMaterialChecks++;
      const ao = fragmentAO(m, backend) ? null : activeAO(m);
      if (m.wireframe) {
        if (m.isShaderMaterial || m.transmission > 0 || m.isNodeMaterial)
          fail('Wireframe requires a non-transmissive built-in mesh material');
        g = wireframeGeometry(g);
      }
      const range = g.drawRange,
        start = range.start;
      const available = object[quads]
        ? object[quads].count * 6
        : (g.index?.count ?? g.attributes.position.count) - start;
      const count = Math.min(range.count, available);
      if (count <= 0) continue;
      if (m.wireframe)
        counters.expandedSegments += (count / 2) * (object.isInstancedMesh ? object.count : 1);
      if (m.alphaToCoverage && samples === 4) counters.alphaToCoverage++;
      if (
        !Number.isSafeInteger(start) ||
        start < 0 ||
        !Number.isSafeInteger(count) ||
        count % 3 !== 0
      )
        fail('invalid triangle draw range');
      // Distinct materials with the same shader factors can share a draw.
      // Keep per-object tints in the instance stream, including on color edits.
      const shadowFlags = shadows
        ? (object.castShadow ? 4 : 0) | (object.receiveShadow ? 8 : 0)
        : 0;

      const rgb = m.vertexColors && g.attributes.color;
      // Secondary AO UVs share the packed normal/vertex-tint lane.
      const colored = !!rgb || !!ao || activeAO(m)?.channel === 1;
      const hdr = rgb && !diagnostic && rgb.array instanceof Float32Array;
      const perBatch =
        object === sky ||
        m.isMeshNormalMaterial ||
        nodeTint ||
        object.isInstancedMesh ||
        Math.max(m.color.r, m.color.g, m.color.b) > 1;
      // A shared material can occur in several shader variants within one
      // pass. Group by all per-mesh flags without retaining stale uniforms.
      // WebGL flips the winding for a reflected mesh. Do this per object,
      // without mutating shared materials, vertex buffers or shadow state.
      let side = original.isMesh ? m.side : DoubleSide;
      const splitFaces = doublePass(original, m);
      const mirrored =
        (side === FrontSide || side === BackSide || m.transmission > 0 || splitFaces) &&
        reversesWinding(original.matrixWorld);
      if (mirrored && side !== DoubleSide) side = side === FrontSide ? BackSide : FrontSide;
      const variant =
        (shadowFlags >> 2) |
        (colored ? 4 : 0) |
        (hdr ? 8 : 0) |
        (perBatch ? 16 : 0) |
        (mirrored ? 32 : 0);
      const keys = (this.#materialKeys[variant] ??= new WeakMap());
      const materialKey = baked ? object : m;
      let entry = keys.get(materialKey);
      if (entry?.pass !== pass) {
        counters.materialVariants++;
        const flags = shadowFlags | (colored ? 16 : 0);
        const next = materialRow(
          m,
          perBatch,
          hdr,
          baked?.farDepth || object === sky,
          flags,
          exposure,
          entry,
          side,
        );
        if (entry === next) counters.materialReused++;
        else keys.set(materialKey, next);
        entry = next;
        entry.pass = pass;
        entry.slot = register(entry, m, local, extra);
      }
      // Distinct material state can share geometry across changing frame
      // parameters. Do not invalidate the vertex buffers for a light fade.
      // Opaque built-ins only. Keep custom shaders, explicit ordering,
      // coverage and view-dependent geometry on independent draw handles.
      const group =
        object[instanceSource]?.merge &&
        object.isInstancedMesh &&
        original === object &&
        g === object.geometry &&
        m === object.material &&
        !override &&
        !baked &&
        !screen &&
        !hasPose(object) &&
        !object.renderOrder &&
        !groupOrder(object)
          ? groupInstances((groups ??= new Map()), object, m, variant)
          : null;
      const batchKey =
        group ??
        (object.isInstancedMesh || hasPose(object) || baked || m.transparent || m.transmission > 0
          ? 'o' + object.id
          : !surface &&
              !local &&
              !perBatch &&
              !m.alphaToCoverage &&
              !m.emissiveMap &&
              basicCube(m) &&
              !m.tideProgram
            ? entry.batchStyle
            : extra || surface || m.alphaToCoverage || m.emissiveMap || perBatch
              ? 'm' + m.id + ':' + shadowFlags + (mirrored ? ':mirror' : '')
              : entry.style);
      const key =
        (screen ? 'ui:' : '') +
        (surface ? 'surface:' + m.id + ':' : '') +
        g.id +
        ':' +
        (m.map?.id ?? '-') +
        ':' +
        (ao?.id ?? '-') +
        ':' +
        batchKey;
      const b = this.#resources.batch(
        key, backend, original, override, m, surface, pass,
        member && batchKey === entry.style && !m.map && !ao && !m.vertexColors && !m.wireframe
          ? this.#members.previousKey(object, m, shadows, mirrored) : undefined,
        scene.id,
      );
      if (!b.objects.length) {
        if (m.transmission > 0) counters.transmissionBatches++;
        if (m.transparent || m.transmission > 0) {
          // Glass can be transmissive even when its coverage is opaque.
          // Keep siblings independently sortable even for shared resources.
          view.push(b.id, groupOrder(original), order(original.renderOrder), original.id);
          if (splitFaces) {
            counters.transparentDoublePasses++;
            // Refractive batches already carry winding in their physical row.
            if (!(m.transmission > 0))
              materialRows.push(16777242, b.id, mirrored ? -1 : 1, 0, 0, 0);
          }
          sortSources.push(original);
        }
        b.instanceCount = 0;
        b.start = start;
        b.count = count;
        b.material = m;
        b.frameRow = entry;
        // A double-sided glass mesh contributes its back faces to a
        // separate transmission pass, even with a mirrored parent.
        b.glassFaces = m.transmission > 0 && side === DoubleSide ? (mirrored ? -1 : 1) : 0;
        b.surface = surface;
        b.screen = screen;
        b.override = baked?.material ?? override;
        b.shade = baked?.shade;
        if (b.shade) b.shade.camera = camera;
        b.white = perBatch;
        b.hdr = hdr;
        b.source = g;
        b.slot = entry.slot;
        b.instancePalette = m.isInstanceNodeMaterial
          ? instancePalette(object, m, entry, (stamp - this.#nodeEpoch) / 1000, (row) =>
              register(row, m, local, extra),
            )
          : null;
      }
      if (
        ((member && !perBatch) || (solid && object.isInstancedMesh)) &&
        !baked && !surface && !extra && !m.transparent &&
        !m.transmission && !m.wireframe && !m.vertexColors && !m.map &&
        !m.alphaToCoverage && !m.tideProgram && !m.isNodeEffect &&
        !m.isInstanceNodeMaterial && !hasPose(object) && surfaces.has(m)
      ) this.#members.remember(object, m, entry, key, pass, shadows, mirrored, !!solid);
      b.objects.push(object);
      if (patch) plan.batches[index] = b;
      if (object.isInstancedMesh) b.instanceCount += object.count;
      if (object !== sky && !screen && outputTarget?.[observeDraw]) {
        // Deformed objects own a single-object batch. Observe those after
        // geometry sync so consumers can reuse its resolved vertex stream.
        if (hasPose(object)) b.poseSide = side;
        else outputTarget[observeDraw](object, g, side);
      }
    }
    if (counters.transmissionBatches) {
      counters.transmissionLayers = Math.min(8, counters.transmissionBatches);
      if (
        !(
          Number.isFinite(transmissionScale) &&
          Math.fround(transmissionScale) > 0 &&
          transmissionScale <= 1
        )
      )
        fail('transmissionResolutionScale must be in (0, 1]');
      // r188's WebGPU RenderList puts glass and ordinary transparent
      // objects in one list. WebGLRenderLists draws the glass list first.
      const interleave =
        renderer?.isWebGPURenderer && sortSources.length > counters.transmissionBatches;
      if (transmissionScale !== 1 || interleave)
        materialRows.push(16777234, transmissionScale, interleave ? 1 : 0, 0, 0, 0);
    }
    for (let i = 0; i < sortSources.length; i++) {
      const source = sortSources[i];
      if (sortSources.length === 1 && !source.isPoints && !source.isLine && !source.isSprite) break;
      const row = startOrder + i * 4;
      const group = view[row + 1];
      const object = view[row + 2];
      const z = sortDepth(source, this.#sortCenter, this.#clip);
      if (!Number.isFinite(Math.fround(z))) fail('Non-finite transparent sort depth');
      // Keep the low parts of all three keys through the f32 bridge. The
      // backend still owns sorting and the object id breaks exact ties.
      view[row + 1] = Math.fround(group);
      view[row + 2] = Math.fround(object);
      materialRows.push(
        16777232,
        view[row],
        Math.fround(z),
        z - Math.fround(z),
        group - view[row + 1],
        object - view[row + 2],
      );
    }
    // The camera, lights and exposure occupy an even number of words.
    // A negative row count distinguishes the optional draw-order suffix.
    if (view.length > startOrder) view.push((startOrder - view.length) / 4);
    // WebGL's framebuffer starts at the lower left. Its four sample
    // locations are mirrored relative to a top-left WebGPU render target.
    // Mixed shader passes own their own clip transform and stay native.
    const bottomOrigin =
      renderer?.currentSamples === 4 && !renderer.isWebGPURenderer && !custom.length;
    if (bottomOrigin) {
      if (view.length === startOrder) view.push(-5, 4);
      else view.splice(startOrder, 0, -5, 4);
    }
    counters.sampleOrigin = bottomOrigin ? 'bottom-left' : 'top-left';
    // A dense transparent scene may exceed the host's argument count limit.
    if (materialRows.length)
      view = view.slice(0, beforeOutput).concat(materialRows, view.slice(beforeOutput));
    if (planarSource) view.push(planarSource, -12.5);
    const walked = clock();
    // Diagnostic subintervals partition batchMs; never add them to it.
    if (collected != null) {
      counters.collectMs = collected - start - matrixMs;
      counters.viewMs = tested - collected;
      counters.classifyMs = walked - tested;
    }
    // Batch ordinary mesh updates once per render. Never submit a stale
    // Rust world for a manually controlled subtree.
    const runs = matrix.matrixFallbacks ? null :
      tree?.executeWorld ? this.#world : tree?.syncInstances ? this.#instances : null;
    if (runs === this.#world) runs.begin(tree);
    else runs?.begin(tree.matrixPatches === true);
    let bytes = 0,
      triangles = 0,
      uploads = 0;
    // Keep old batches alive until new batches have acquired their Source
    // revisions. The backend only holds weak references to base images.
    let expired;
    const drawOrder = this.#resources.drawOrder;
    for (let i = 0; i < drawOrder.length; i++) {
      const b = drawOrder[i];
      if (b.drawPass !== pass || !b.objects.length) {
        if (!this.#resources.hide(b, scene.id, target, pass, counters)) (expired ??= []).push(b);
        continue;
      }
      if (runs === this.#world && b.frameSpan) {
        const prepared = runs.retain(drawOrder, i, pass, counters);
        if (prepared) {
          i += prepared - 1;
          continue;
        }
      }
      this.#resources.unwatch(b, pass);
      const mesh = b.objects[0];
      const indexUpdates = counters.indexUpdates;
      const replaced = geometry(
        backend,
        b,
        mesh,
        b.material,
        b.start,
        b.count,
        this.#images,
        counters,
      );
      if (outputTarget?.[observeDraw] && hasPose(mesh) && !b.screen && mesh !== sky)
        outputTarget[observeDraw](mesh, b.source, b.poseSide, b.pose?.attributes.position);
      if (replaced) uploads++;
      else if (b.hiddenAt !== undefined && counters.indexUpdates === indexUpdates)
        counters.geometryCacheHits++;
      if (b.surface) this.#surfaces.sync(backend, b, replaced, counters);
      b.lastScene = scene.id;
      b.lastTarget = target;
      b.lastPass = pass;
      b.hiddenAt = undefined;
      const instances = mesh.isInstancedMesh ? b.instanceCount : b.objects.length;
      b.instanceCapacity = Math.max(b.instanceCapacity ?? 0, instances);
      if (b.screen || !runs?.queue(b, counters)) bytes += sync(backend, b, b.slot, counters);
      if (!b.material[lineList] && !b.material.wireframe) triangles += b.triangles * instances;
    }
    if (runs === this.#world) triangles += runs.preparedTriangles;
    if (expired) for (const b of expired) this.#resources.remove(b, counters);
    this.#resources.sweep(scene.id, target, pass, counters);
    if (runs) bytes += runs.flush(tree, backend, counters, sync);
    // Data submission methods only. Count array payloads separately from
    // scalar arguments, read-only statistics and actual GPU instance writes.
    counters.transferCalls += uploads + 1;
    if (!cameraTable) counters.materialBytes = counters.materialEdits * (previous ? 36 : 32);
    counters.transferBytes +=
      counters.geometryBytes -
      counters.nativeQuadBytes +
      counters.textureBytes -
      counters.canvasUploadBytes -
      counters.imageUploadBytes +
      4 * view.length;
    // Publish only after the host accepted the submission. A rejected frame
    // or a warmup backend forces a complete replacement on the next draw.
    this.#committed = null;
    const synced = clock();
    const shaders = custom.length ? layer(custom) : null;
    if (shaders) {
      triangles += shaders.render.triangles;
      for (const key of [
        'passDraws',
        'transparentDoublePasses',
        'alphaToCoverage',
        'passBytes',
        'passEdits',
        'passExpandedBytes',
        'transferCalls',
        'geometryBytes',
        'textureBytes',
        'transferBytes',
        'textureUploads',
      ]) {
        counters[key] = (counters[key] ?? 0) + (shaders.tide[key] ?? 0);
      }
    }
    const accepted = cameraTable
      ? this.#submitCamera(backend, target, new Float32Array(view), entries, counters)
      : target
        ? backend.target_scene(target, Float32Array.from(view), Float32Array.from(palette))
        : previous
          ? backend.render_materials(Float32Array.from(view), slots.size, this.#edits(counters.materialEdits))
          : backend.render(width, height, view, palette);
    counters.transferBytes += counters.materialBytes;
    if (!accepted) {
      this.#resetFrames();
      return;
    }
    // A target released during submission must not publish a new layout.
    if (plan && (!target || this.#frameTarget)) {
      if (plan.pending) this.#frames.commit(plan);
      if (!plan.spans &&
          (!shadowVolume || shadowVolume.intersectsObject === Frustum.prototype.intersectsObject))
        this.#frames.capture(plan, this.#resources, visible, counters);
    }
    if (!target && backend.render_materials) this.#committed = { backend, entries };
    const submitted = clock();
    info.render.frame++;
    readDrawStats(backend, info.render, counters);
    info.render.triangles = triangles;
    // These counters belong to this frame alone. Publish them once rather
    // than enumerating and copying the entire record after every draw.
    counters.batchMs = start == null ? null : walked - start - matrixMs;
    counters.syncMs = start == null ? null : synced - walked;
    counters.submitMs = start == null ? null : submitted - synced;
    counters.materialSlots = slots.size;
    counters.instanceBytes = bytes + (shaders?.tide.instanceBytes ?? 0);
    counters.geometryUploads = uploads + (shaders?.tide.geometryUploads ?? 0);
    counters.adapter = backend.adapter();
    if (diagnostic) counters.diagnostics = diagnostic;
    counters.retainedScene = false;
    counters.retainedChecks = 0;
    info.tide = counters;
    // Exclude live deformation, unready assets and custom passes. A zero
    // count stream has no batch, so rebuilding on a count change is vital.
    if (
      key &&
      // The static replay skips transform evaluation entirely. A bound
      // pose can advance without publishing any JS dirty notification.
      !matrix.poseResolved &&
      !shaders &&
      !counters.pendingSurfaceMaps &&
      counters.environmentMap !== 'pending' &&
      !counters.customHooks &&
      !counters.bakedShaders &&
      (!sky || (sky.isMesh && !sky.material?.isShaderMaterial && !sky.material?.isNodeMaterial)) &&
      objects.every(
        (o) =>
          o.isMesh &&
          !o.isSkinnedMesh &&
          !o.morphTargetInfluences &&
          !o.material?.isShaderMaterial &&
          !o.material?.isNodeMaterial,
      )
    ) {
      const bindings = objects
        .filter((o) => o[instanceSource])
        .map((o) => [o, o[instanceSource], o.count]);
      const streams = [...this.#resources.batches.values()].filter(
        (b) => b.objects[0]?.[instanceSource],
      );
      const bound = new Set(streams.flatMap((b) => b.objects));
      if (
        bindings.length &&
        streams.length &&
        bindings.every(([o, , n]) => n === 0 || bound.has(o))
      ) {
        const guard =
          revision === null
            ? sceneGuard(
                scene,
                matrix.matrixNativeScan ? this.#tree.retainedTransforms(scene) : null,
                shadows,
              )
            : null;
        if (revision === null && !guard) return;
        const idle = { ...info.tide };
        for (const name in idle) if (typeof idle[name] === 'number') idle[name] = 0;
        for (const field of [
          'materialSlots',
          'samples',
          'alphaToCoverage',
          'environmentIntensity',
          'physicalApproximations',
          'transmissionBatches',
          'transparentDoublePasses',
          'transmissionLayers',
          'environmentApproximations',
          'independentEmissiveMaps',
          'vertexAO',
          'fragmentAO',
        ]) {
          idle[field] = info.tide[field];
        }
        idle.retainedScene = true;
        idle.retainedChecks = guard?.nodes ?? 0;
        idle.retainedTracking = guard?.tracking ?? 'manual';
        idle.transferCalls = 1;
        idle.transferBytes = 4 * (view.length + (backend.render_materials ? 0 : palette.length));
        const ticket =
          fast && this.#committed && backend.render_retained && backend.retained_view
            ? backend.retained_view()
            : undefined;
        if (ticket !== undefined) this.#committed.ticket = ticket;
        this.#snapshot = {
          fast,
          ticket,
          sceneId: scene.id,
          world: fast && camera.matrixWorld.elements.slice(),
          projection: fast && camera.projectionMatrix.elements.slice(),
          inverse: fast && camera.matrixWorldInverse.elements.slice(),
          key,
          guard,
          backend,
          bindings,
          streams,
          triangles,
          width,
          height,
          view: Float32Array.from(view),
          palette: Float32Array.from(palette),
          slots: slots.size,
          committed: this.#committed,
          idle,
        };
      }
    }
  }
}
