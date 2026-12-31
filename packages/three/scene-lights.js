// Encode a camera's view, lights and shadows. Probe and projector bindings
// live across draws, so change ownership only after a successful upload.
import {
  Frustum,
  Camera,
  LightShadow,
  Object3D,
  OrthographicCamera,
  WebGPUCoordinateSystem,
  LinearSRGBColorSpace,
  SRGBColorSpace,
  NoColorSpace,
  UVMapping,
  EquirectangularReflectionMapping,
  RGBAFormat,
  HalfFloatType,
  UnsignedByteType,
  Color,
  Matrix4,
  Vector3,
  WebGLCoordinateSystem,
} from './three.core.js';
import { panorama, probeCube } from './probes.js';
import { pixels } from './scene-images.js';
import { basicCube, sharedProbe } from './scene-materials.js';
import { fail } from './scene-resources.js';

function clipMatrix(camera) {
  // Convert OpenGL clip depth to WebGPU only once, preserving camera roll,
  // off-axis matrices, orthographic cameras and custom view offsets.
  const clip = new Matrix4().multiplyMatrices(
    camera.projectionMatrix,
    camera.matrixWorldInverse,
  ).elements;
  if (camera.coordinateSystem === WebGLCoordinateSystem)
    for (let i = 2; i < 16; i += 4) clip[i] = (clip[i] + clip[i + 1]) * 0.5;
  return clip;
}

const updateShadow = LightShadow.prototype.updateMatrices;
const refreshMatrix = LightShadow.prototype._updateMatrix;
const projection = OrthographicCamera.prototype.updateProjectionMatrix;
const updateWorld = Camera.prototype.updateMatrixWorld;
const updateParents = Camera.prototype.updateWorldMatrix;
const updateLocal = Object3D.prototype.updateMatrix;
const orthographic = Matrix4.prototype.makeOrthographic;
const setPlanes = Frustum.prototype.setFromProjectionMatrix;
const lookAt = Object3D.prototype.lookAt;

// Only an independent, canonical directional shadow can skip the public
// update calls. Read both the inputs and all exposed results on every hit.
// A custom rig, camera, projection or output layout keeps the normal path.
function shadowMatrix(light, backend, counters, primary) {
  const shadow = light.shadow;
  const c = shadow.camera;
  const reusable = primary && backend.shadow_projection && light.isDirectionalLight &&
    shadow.updateMatrices === updateShadow && shadow._updateMatrix === refreshMatrix &&
    shadow.getFrustum === LightShadow.prototype.getFrustum &&
    Object.getPrototypeOf(c) === OrthographicCamera.prototype &&
    c.updateProjectionMatrix === projection && c.updateMatrixWorld === updateWorld &&
    c.updateWorldMatrix === updateParents && c.updateMatrix === updateLocal &&
    c.projectionMatrix.makeOrthographic === orthographic &&
    shadow.getFrustum().setFromProjectionMatrix === setPlanes &&
    c.lookAt === lookAt && c.parent === null && !c.children.length && c.pivot === null &&
    c.matrixAutoUpdate && c.matrixWorldAutoUpdate && c.view === null &&
    !c.matrixWorldNeedsUpdate && c.rotation.order === 'XYZ';
  if (reusable) {
    const position = light.matrixWorld.__tideMatrixStorage ?? light.matrixWorld.elements;
    const target = light.target.matrixWorld.__tideMatrixStorage ?? light.target.matrixWorld.elements;
    const capture = (publish) => {
      counters.transferCalls++;
      return backend.shadow_projection(
        [
          light.id, c.id,
          position[12], position[13], position[14], target[12], target[13], target[14],
          c.left, c.right, c.bottom, c.top, c.zoom, c.near, c.far,
          c.coordinateSystem, +c.reversedDepth,
          c.up.x, c.up.y, c.up.z, c.scale.x, c.scale.y, c.scale.z,
          c.position.x, c.position.y, c.position.z,
          c.quaternion.x, c.quaternion.y, c.quaternion.z, c.quaternion.w,
          c.rotation.x, c.rotation.y, c.rotation.z,
        ],
        [
          c.projectionMatrix.elements, c.matrixWorldInverse.elements,
          c.projectionMatrixInverse.elements, c.matrix.elements, c.matrixWorld.elements,
          shadow.matrix.elements,
        ],
        shadow.getFrustum().planes,
        c.coordinateSystem === WebGLCoordinateSystem,
        publish,
      );
    };
    const clip = capture(false);
    if (clip) {
      counters.shadowReuses++;
      return clip;
    }
    c.updateProjectionMatrix();
    shadow.updateMatrices(light);
    return capture(true) ?? clipMatrix(c);
  }
  c.updateProjectionMatrix();
  shadow.updateMatrices(light);
  return clipMatrix(c);
}

function cameraClip(camera, backend, counters, matrix, frustum) {
  // Explicit reversed depth and accessor-backed matrices retain the
  // reference renderer's exact read order and frustum semantics.
  if (matrix && frustum && backend.prepare_view && !camera.reversedDepth &&
      (camera.coordinateSystem === WebGLCoordinateSystem ||
       camera.coordinateSystem === WebGPUCoordinateSystem)) {
    const p = Object.getOwnPropertyDescriptor(camera, 'projectionMatrix')?.value;
    const v = Object.getOwnPropertyDescriptor(camera, 'matrixWorldInverse')?.value;
    const projection = p && Object.getOwnPropertyDescriptor(p, 'elements')?.value;
    const inverse = v && Object.getOwnPropertyDescriptor(v, 'elements')?.value;
    if (Array.isArray(projection) && Array.isArray(inverse)) {
      counters.transferCalls++;
      const clip = backend.prepare_view(
        projection, inverse, camera.coordinateSystem === WebGLCoordinateSystem,
        matrix.elements, frustum.planes,
      );
      if (clip) {
        counters.viewNative = 1;
        return clip;
      }
    }
  }
  return clipMatrix(camera);
}

// A point light consumes six layers. The primary camera in the fixed header
// also carries the optional projected texture (one RGBA8 image per view).
function selectLights(lights, shadows, dynamic) {
  let sun, projector, spot;
  const casts = (light) =>
    shadows && light.castShadow && light.intensity > 0 && light.shadow?.intensity !== 0;
  let localCount = 0,
    layers = 0,
    dynamicPoints = 0,
    spotCount = 0;
  for (const light of lights) {
    const active = casts(light);
    if (light.isDirectionalLight) {
      if (sun) localCount++;
      if (!sun || (active && (!casts(sun) || light.id < sun.id))) sun = light;
    } else if (light.isSpotLight) {
      spotCount++;
      localCount++;
      if (light.map) {
        if (projector) fail('only one SpotLight.map texture is supported per view');
        projector = light;
      }
      if (active && (!spot || light.id < spot.id)) spot = light;
    } else if (light.isPointLight) {
      if (dynamic && !active) {
        if (++dynamicPoints > 64)
          fail('DynamicLighting supports at most 64 unshadowed point lights');
        continue;
      }
      localCount++;
    } else continue;
    if (active) layers += light.isPointLight ? 6 : 1;
  }
  if (localCount > 8)
    fail(
      `use at most 8 PointLight, SpotLight and additional directional lights combined (got ${localCount})`,
    );
  if (layers > 12)
    fail(`at most 12 shadow layers per view (got ${layers}, PointLight uses 6 layers)`);
  projector ??= sun && casts(sun) ? sun : spot;
  // Rust packs points and secondary directional lights before all spots.
  const firstSpot = localCount - spotCount + 1;
  return { sun, projector, casts, firstSpot, dynamicPoints };
}

// Use an enclosing box for all six cube faces, including the corners.
// Multi-light views conservatively retain geometry visible to any caster.
function pointVolume(p, far) {
  return new Frustum().setFromProjectionMatrix(
    new Matrix4().makeOrthographic(
      p.x - far,
      p.x + far,
      p.y + far,
      p.y - far,
      -p.z - far,
      -p.z + far,
    ),
  );
}
function shadowVolume(volumes, fast) {
  if (volumes.length < 2) return volumes[0];
  return {
    intersectsObject(object) {
      return volumes.some((volume) => intersects(volume, object, fast));
    },
  };
}

// Engine-only reads must not expose a mutable Matrix4 array to application
// code. Exposure permanently switches its owner to per-frame matrix checks.
function lightPosition(object, fast) {
  const data = fast && object.matrixWorld.__tideMatrixStorage;
  return data
    ? new Vector3().fromArray(data, 12)
    : new Vector3().setFromMatrixPosition(object.matrixWorld);
}
export function intersects(frustum, object, fast) {
  const data = fast && object.matrixWorld.__tideMatrixStorage;
  if (
    !data ||
    object.boundingSphere !== undefined ||
    frustum.intersectsObject !== Frustum.prototype.intersectsObject
  )
    return frustum.intersectsObject(object);
  // Frustum uses only geometry and matrixWorld in this branch. Pass a
  // private copy on extraction, never the host's mutable transform storage.
  return frustum.intersectsObject({
    geometry: object.geometry,
    matrixWorld: new Matrix4().fromArray(data),
  });
}
const emptyShadow = new Array(20).fill(0);

function viewData(scene, camera, background, lights, selection, fast, backend, counters, matrix, frustum) {
  const { sun, projector, casts } = selection;
  const data = cameraClip(camera, backend, counters, matrix, frustum);
  const eye = new Vector3().setFromMatrixPosition(camera.matrixWorld);
  const fog = scene.fog;
  if (
    (scene.background && !scene.background.isColor && !scene.background.isTexture) ||
    (fog && !fog.isFog && !fog.isFogExp2)
  )
    fail('only solid, UV or equirectangular backgrounds, Fog and FogExp2 are supported');
  if (fog?.isFogExp2 && (!Number.isFinite(fog.density) || fog.density < 0))
    fail('FogExp2 density must be finite and nonnegative');
  if (fog?.isFog && !(fog.far > 0)) fail('Fog far must be positive');
  data.push(
    eye.x,
    eye.y,
    eye.z,
    scene.background?.getHex?.() ?? background,
    0,
    0,
    0,
    0,
    0,
    1,
    0,
    0,
    0,
    -1,
    fog?.color.getHex() ?? 0,
    // Keep the three-float fog record. A far tag of -1 selects density.
    fog?.isFogExp2 ? fog.density : (fog?.near ?? 0),
    fog?.isFogExp2 ? -1 : (fog?.far ?? 0),
  );
  // Directional shadow map size, depth bias, normal bias, intensity, then
  // the light camera's world-to-clip matrix and optional orthographic view.
  data.push(...emptyShadow);
  const ortho = new Vector3();
  if (camera.isOrthographicCamera) ortho.setFromMatrixColumn(camera.matrixWorld, 2).normalize();
  data.push(ortho.x, ortho.y, ortho.z);
  // Extended shadow rows follow all light records, before any output
  // transform trailer. The tag is one above the largest RGB24 value.
  const additional = [],
    volumes = [];
  let pointSlot = 1,
    spotSlot = selection.firstSpot;
  function projection(light, slot, pos) {
    const active = casts(light);
    const map = light.isSpotLight && light.map;
    const projected = map?.image?.width && map.image.height;
    if (!active && !projected) return;
    const shadow = light.shadow;
    const { x, y } = shadow.mapSize;
    if (x !== y || !Number.isSafeInteger(x) || x < 1 || x > 2048)
      fail('expected a positive square shadow map up to 2048 pixels per side');
    const { bias, normalBias, intensity, radius, camera } = shadow;
    if (
      ![bias, normalBias, intensity, radius].every(Number.isFinite) ||
      intensity < 0 ||
      intensity > 1 ||
      radius < 0
    )
      fail('expected finite shadow bias, normalBias, radius >= 0 and intensity in [0, 1]');
    const pcss = shadow.filter === 'pcss';
    if (pcss && !light.isDirectionalLight) fail('PCSS requires a directional light');
    const fields = [
      pcss ? 16777244 : 16777216,
      slot,
      light.isPointLight ? 6 : 1,
      x,
      bias,
      normalBias,
      intensity,
      radius,
    ];
    if (light.isPointLight) {
      const near = camera.near,
        far = light.distance || camera.far;
      if (!(near > 0 && far > near && Number.isFinite(far)))
        fail('PointLight shadow requires 0 < near < far (distance when nonzero)');
      additional.push(...fields, near, far, 0, 0);
      volumes.push(pointVolume(pos, far));
      return;
    }
    const matrix = shadowMatrix(light, backend, counters, light === projector);
    if (active) volumes.push(shadow.getFrustum());
    // Default-radius primary projections keep the compact header. A map
    // can be sampled even while this light's shadow is disabled.
    const primary = light === projector && radius === 1 && !pcss;
    if (projected || primary) {
      const mode = projected ? (map.flipY ? 1 : 2) : 0;
      const size = primary && active ? x : 0;
      data[33] = light.isSpotLight ? -(4096 * mode + size) : size;
      data[34] = bias;
      data[35] = normalBias;
      data[36] = size ? intensity : 0;
      for (let i = 0; i < 16; i++) data[37 + i] = matrix[i];
    }
    if (active && !primary) additional.push(...fields, ...matrix);
  }
  // Offscreen cameras cannot reuse a retained view, but the native
  // transform tree still owns their unexposed light matrices.
  const privateLights = fast || (counters.matrixNativeScan && !counters.matrixFallbacks);
  const ambient = new Color(0);
  let hemi = false;
  for (const light of lights) {
    const color = light.color.getHex(),
      intensity = light.intensity;
    const pos = lightPosition(light, privateLights);
    if (light.isAmbientLight) ambient.add(light.color.clone().multiplyScalar(intensity));
    else if (light.isDirectionalLight) {
      if (light.target.parent === null && light.target.matrixWorldAutoUpdate)
        light.target.updateMatrixWorld();
      const d = pos.sub(lightPosition(light.target, privateLights)).normalize();
      if (!d.lengthSq()) fail('directional light coincides with target');
      if (light !== sun) {
        // -2 selects an additional directional axis in the bridge.
        projection(light, pointSlot++);
        data.push(color, intensity, d.x, d.y, d.z, -2);
      } else {
        projection(light, 0);
        data[22] = color;
        data[23] = intensity;
        data[24] = d.x;
        data[25] = d.y;
        data[26] = d.z;
      }
    } else if (light.isHemisphereLight) {
      if (!(pos.lengthSq() > 0) || !(Number.isFinite(intensity) && intensity >= 0))
        fail('HemisphereLight requires a direction and nonnegative finite intensity');
      const ground = light.groundColor.getHex();
      if (!hemi && pos.y > 0 && pos.x === 0 && pos.z === 0) {
        hemi = true;
        data[27] = color;
        data[28] = ground;
        data[29] = intensity;
      } else {
        // The bridge folds all other hemispheres into one affine RGB
        // irradiance field, independent of the direct-light budget.
        pos.normalize();
        additional.push(16777226, color, ground, intensity, 0, 0, pos.x, pos.y, pos.z, 0, 0, 0);
      }
    } else if (light.isSpotLight) {
      const { distance, angle, penumbra, decay, target } = light;
      if (!(angle > 0 && angle <= Math.PI / 2)) fail('SpotLight.angle must be in (0, PI/2]');
      if (!(penumbra >= 0 && penumbra <= 1)) fail('SpotLight.penumbra must be in [0, 1]');
      if (![intensity, distance, decay].every((n) => Number.isFinite(n) && n >= 0))
        fail('SpotLight intensity, distance and decay must be finite and nonnegative');
      if (!target?.isObject3D) fail('SpotLight.target must be an Object3D');
      if (target.parent === null && target.matrixWorldAutoUpdate) target.updateMatrixWorld();
      const aim = lightPosition(target, privateLights);
      if (pos.equals(aim) || !Number.isFinite(pos.distanceToSquared(aim)))
        fail('SpotLight needs a finite position and distinct finite target');
      projection(light, spotSlot++);
      // Negative -(rgb+1) tags two six-word rows. Even white is exact in f32.
      data.push(-1 - color, intensity, pos.x, pos.y, pos.z, distance);
      data.push(aim.x, aim.y, aim.z, angle, penumbra, decay);
    } else if (light.isPointLight) {
      if (![intensity, light.distance, light.decay].every((n) => Number.isFinite(n) && n >= 0))
        fail('PointLight intensity, distance and decay must be finite and nonnegative');
      if (selection.dynamicPoints && !casts(light)) {
        additional.push(
          16777228,
          color,
          intensity,
          light.distance,
          light.decay,
          0,
          pos.x,
          pos.y,
          pos.z,
          0,
          0,
          0,
        );
        continue;
      }
      projection(light, pointSlot, pos);
      if (light.decay !== 2) additional.push(16777224, pointSlot, light.decay, 0, 0, 0);
      pointSlot++;
      data.push(color, intensity, pos.x, pos.y, pos.z, light.distance);
    } else fail('unsupported light ' + light.type);
  }
  const strength = Math.max(ambient.r, ambient.g, ambient.b);
  if (strength > 0) {
    data[20] = ambient.multiplyScalar(1 / strength).getHex();
    data[21] = strength;
  }
  data.push(...additional);
  return { view: data, shadowVolume: shadowVolume(volumes, fast) };
}

function syncProjector(resources, backend, lights, light, counters) {
  // Rust packs point lights first, then spots in stable order.
  lights.splice(lights.indexOf(light), 1);
  lights.unshift(light);
  const map = light.map;
  if (!map) return;
  if (
    !backend.projector_image ||
    map.type !== UnsignedByteType ||
    map.format !== RGBAFormat ||
    map.mapping !== UVMapping ||
    map.isRenderTargetTexture ||
    map.isCubeTexture ||
    map.isCompressedTexture ||
    ![SRGBColorSpace, LinearSRGBColorSpace, NoColorSpace].includes(map.colorSpace)
  )
    fail('SpotLight.map requires an RGBA8 2D texture and projector backend');
  if (!map.image?.width || !map.image?.height) return;
  const last = resources.light('projector');
  if (
    last?.source === map.source &&
    last.version === map.source.version &&
    last.image === map.image &&
    last.space === map.colorSpace
  ) {
    resources.trackLight('projector', map, backend, last);
    counters.textureReuses++;
    return;
  }
  const [width, height, data] = pixels(map);
  backend.projector_image(width, height, data, map.colorSpace === SRGBColorSpace);
  counters.transferCalls++;
  counters.textureBytes += data.byteLength;
  counters.textureUploads++;
  resources.trackLight('projector', map, backend, {
    source: map.source,
    version: map.source.version,
    image: map.image,
    space: map.colorSpace,
  });
}

// A renderer has one active probe, shared by all batches and cameras.
// Source edits rebake the cubes. Camera, intensity and yaw edits never do.
function syncEnvironment(resources, backend, scene, counters, objects, view) {
  let sourceMap = scene.environment;
  let intensity = scene.environmentIntensity ?? 1;
  let explicit = false,
    implicit = false,
    transmitting = false;
  // One lighting probe per view. Reject competing environments instead
  // of letting the last material alter every other object's reflections.
  if (backend.physical_maps)
    for (const object of objects) {
      const m = scene.overrideMaterial ?? object.material;
      if (!m?.isMeshStandardMaterial && !basicCube(m ?? {})) continue;
      if (m.transmission > 0) transmitting = true;
      const input = m.envMap;
      if (!input) {
        implicit = true;
        continue;
      }
      if (!sharedProbe(m, scene, backend)) continue;
      if (basicCube(m)) {
        if (sourceMap && input !== sourceMap) fail('only one shared environment per view');
        // Gaussian backgrounds occupy the unfiltered cube binding. A
        // Basic/Phong mirror using it would silently lose its sharp mips.
        if (scene.background === input && scene.backgroundBlurriness > 0)
          fail('A Basic or Phong environment map cannot share a blurred cube background');
        sourceMap = input;
        // A Basic mirror samples the sharp cube independently of probe
        // intensity. Never let its position in the scene alter PBR lighting.
        if (!scene.environment && !explicit) intensity = 0;
        continue;
      }
      const strength = m.envMapIntensity ?? 1;
      if ((sourceMap && input !== sourceMap) || (explicit && strength !== intensity))
        fail('only one shared environment and intensity per view');
      sourceMap = input;
      intensity = strength;
      explicit = true;
    }
  if (
    explicit &&
    implicit &&
    (!scene.environment || intensity !== (scene.environmentIntensity ?? 1))
  )
    fail('cannot mix different environment intensities or probes in a view');
  if (sourceMap?.isDynamicProbeTexture) counters.environmentApproximations++;
  const map = panorama(sourceMap);
  const atmosphere = map?.image?.atmosphere;
  if (atmosphere && (!(atmosphere instanceof Float32Array) || !backend.environment_sky))
    fail('Sky capture requires the native atmosphere pipeline');
  const hdr = map?.type === HalfFloatType;
  if (
    !atmosphere &&
    hdr &&
    (!map.isDataTexture || map.colorSpace === SRGBColorSpace || !backend.environment_hdr)
  )
    fail('expected a linear RGBA16F DataTexture and HDR environment support');
  const srgb = map?.colorSpace === SRGBColorSpace;
  if (map && (!backend.environment_image || !backend.environment_light))
    fail('scene.environment requires the live renderer');
  if (
    map &&
    (!map.isTexture ||
      map.mapping !== EquirectangularReflectionMapping ||
      (!hdr && map.type !== UnsignedByteType) ||
      map.format !== RGBAFormat ||
      map.isCubeTexture ||
      map.isCompressedTexture ||
      map.isVideoTexture ||
      map.isDataArrayTexture ||
      map.isData3DTexture ||
      map.isRenderTargetTexture ||
      (!srgb && map.colorSpace !== NoColorSpace && map.colorSpace !== LinearSRGBColorSpace))
  )
    fail('scene.environment needs an equirectangular RGBA8 or RGBA16F reflection texture');
  const image = map?.image;
  if (!image?.width || !image.height || (map.isDataTexture && !image.data)) {
    if (sourceMap) counters.environmentMap = 'pending';
    resources.clearLight('environment', counters);
    return;
  }
  const rotation = scene.environmentRotation;
  const yaw = rotation?.y ?? 0;
  if (!Number.isFinite(intensity) || intensity < 0 || !Number.isFinite(Math.fround(intensity)))
    fail('scene.environmentIntensity must be finite and nonnegative');
  if (
    (rotation && (rotation.x !== 0 || rotation.z !== 0)) ||
    !Number.isFinite(yaw) ||
    !Number.isFinite(Math.fround(yaw))
  )
    fail('scene.environmentRotation supports a finite Y rotation only');
  const { source, flipY } = map;
  // A shared sharp HDR backdrop retains the probe's linear image. It is
  // filtered before display mapping and is also the source for refraction.
  const blur = sourceMap === scene.background ? (scene.backgroundBlurriness ?? 0) : 0;
  // r188 samples a PMREM background by roughness, even at zero blur.
  // Its lighting and sky share the prefiltered mips and independent yaw.
  const pmrem = sourceMap === scene.background && sourceMap.isPMREMTexture === true;
  const sharedHDR = hdr && sourceMap === scene.background && !blur && !pmrem;
  const panoramaSky = sharedHDR && !sourceMap.isCubeTexture;
  const linearSky = panoramaSky || (sharedHDR && transmitting);
  const cube = !linearSky && backend.environment_cube ? probeCube(map) : undefined;
  if (linearSky || blur > 0 || pmrem)
    view.push(
      16777218,
      scene.backgroundIntensity ?? 1,
      flipY ? 1 : -1,
      blur,
      panoramaSky ? 2 : +pmrem,
      0,
    );
  const sigma = cube?.sigma ?? image.sigma;
  const matches = (entry) =>
    entry?.source === source &&
    entry.version === source.version &&
    entry.pmremVersion === sourceMap.pmremVersion &&
    entry.image === image &&
    entry.hdr === hdr &&
    entry.cube === cube &&
    entry.sigma === sigma &&
    (!linearSky || entry.linearSky) &&
    entry.srgb === srgb &&
    entry.flipY === flipY;
  let current = resources.light('environment');
  if (!matches(current)) current = resources.recallEnvironment(matches, counters);
  if (!current) {
    let bytes;
    if (atmosphere) {
      bytes = atmosphere;
      backend.environment_sky(atmosphere, image.sigma);
    } else if (cube) {
      bytes = cube.bytes;
      backend.environment_cube(cube.side, bytes, hdr, srgb, cube.sigma);
    } else if (hdr) {
      const { width, height, data } = image;
      if (
        !(data instanceof Uint16Array) ||
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width < 1 ||
        height < 1 ||
        data.length !== width * height * 4
      )
        fail('expected RGBA16F environment pixels');
      bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      backend.environment_hdr(width, height, bytes, flipY, linearSky);
    } else {
      const pixels8 = pixels(map);
      bytes = pixels8[2];
      backend.environment_image(pixels8[0], pixels8[1], bytes, srgb, flipY);
    }
    current = {
      source,
      version: source.version,
      pmremVersion: sourceMap.pmremVersion,
      image,
      srgb,
      flipY,
      hdr,
      linearSky,
      cube,
      sigma,
    };
    counters.transferCalls++;
    counters.textureUploads++;
    counters.textureBytes += bytes.byteLength;
    counters.environmentBakes++;
    if (backend.environment_retain) {
      current.handle = backend.environment_retain();
      counters.transferCalls++;
    }
  } else counters.textureReuses++;
  resources.trackEnvironment(sourceMap, backend, current, counters);
  if (current.intensity !== intensity || current.yaw !== yaw) {
    backend.environment_light(intensity, yaw);
    current.intensity = intensity;
    current.yaw = yaw;
    counters.transferCalls++;
  }
  counters.environmentMap = atmosphere
    ? 'sky-hdr'
    : cube
      ? hdr
        ? 'cube-hdr'
        : 'cube'
      : hdr
        ? 'equirectangular-hdr'
        : 'equirectangular';
  counters.environmentIntensity = intensity;
  if (panoramaSky) return 'linear-hdr';
  if (!cube || !scene.background?.isCubeTexture) return false;
  if (sourceMap === scene.background) return true;
  if (
    scene.environment ||
    cube.sigma ||
    map.type !== scene.background.type ||
    map.colorSpace !== scene.background.colorSpace
  )
    return false;
  // fromCubemap() may be a detached snapshot of the background. Compare
  // the packed planes once per revision, never aliasing edited source data.
  const sky = probeCube(panorama(scene.background));
  if (!sky || sky.side !== cube.side) return false;
  if (current.sky !== sky.revision) {
    current.sky = sky.revision;
    const a = new Uint32Array(cube.bytes.buffer);
    const b = new Uint32Array(sky.bytes.buffer);
    current.sharedSky = sky === cube || a.every((word, i) => word === b[i]);
  }
  return current.sharedSky;
}

export function sceneView(
  resources,
  backend,
  scene,
  camera,
  background,
  lights,
  shadows,
  objects,
  fast,
  counters,
  dynamic = false,
  matrix,
  frustum,
) {
  const selection = selectLights(lights, shadows, dynamic);
  counters.dynamicPoints = selection.dynamicPoints;
  const { projector } = selection;
  if (projector?.isSpotLight) syncProjector(resources, backend, lights, projector, counters);
  if (!projector?.map?.image?.width || !projector.map.image.height)
    resources.clearLight('projector', counters);
  const result = viewData(
    scene, camera, background, lights, selection, fast, backend, counters, matrix, frustum,
  );
  result.cubeSky = syncEnvironment(resources, backend, scene, counters, objects, result.view);
  return result;
}
