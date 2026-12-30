// Encode a camera's view, lights and shadows. Probe and projector bindings
// live across draws, so change ownership only after a successful upload.
import {
  Frustum,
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
import { panorama } from './probes.js';
import { pixels } from './scene-images.js';
import { sharedProbe } from './scene-materials.js';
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

// Select from this camera's visible lights before assigning the single sun
// slot. Keep traversal order for all fills and never reorder the public tree.
function selectLights(lights, shadows) {
  let sun, projector;
  let localCount = 0;
  for (const light of lights) {
    const casts = shadows && light.castShadow;
    if (light.isDirectionalLight) {
      if (sun) localCount++;
      if (!sun || casts) sun = light;
      if (!casts) continue;
    } else if (light.isSpotLight) {
      localCount++;
      if (!casts && !light.map) continue;
    } else {
      if (light.isPointLight) localCount++;
      continue;
    }
    if (projector) {
      const reason =
        projector.isDirectionalLight && light.isDirectionalLight
          ? 'only one directional light can cast shadows with castShadow enabled'
          : 'only one spotlight projection or directional shadow camera is supported';
      const label = (l) => l.name || '#' + l.id;
      fail(`${reason} (conflict between ${label(projector)} and ${label(light)})`);
    }
    projector = light;
  }
  if (localCount > 8)
    fail(
      `use at most 8 PointLight, SpotLight and additional directional lights combined (got ${localCount})`,
    );
  return { sun, projector, caster: shadows && projector?.castShadow ? projector : null };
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
function viewData(scene, camera, background, lights, sun, caster, fast) {
  const clip = clipMatrix(camera);
  const eye = new Vector3().setFromMatrixPosition(camera.matrixWorld);
  const fog = scene.fog;
  if (
    (scene.background && !scene.background.isColor && !scene.background.isTexture) ||
    (fog && !fog.isFog && !fog.isFogExp2)
  )
    fail('only solid or equirectangular backgrounds, Fog and FogExp2 are supported');
  if (fog?.isFogExp2 && (!Number.isFinite(fog.density) || fog.density < 0))
    fail('FogExp2 density must be finite and nonnegative');
  if (fog?.isFog && !(fog.far > 0)) fail('Fog far must be positive');
  const data = [
    ...clip,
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
  ];
  // Directional shadow map size, depth bias, normal bias, intensity, then
  // the light camera's world-to-clip matrix and optional orthographic view.
  data.push(...new Array(20).fill(0));
  const ortho = new Vector3();
  if (camera.isOrthographicCamera) ortho.setFromMatrixColumn(camera.matrixWorld, 2).normalize();
  data.push(ortho.x, ortho.y, ortho.z);
  const ambient = new Color(0);
  let hemi = false;
  for (const light of lights) {
    const color = light.color.getHex(),
      intensity = light.intensity;
    const pos = lightPosition(light, fast);
    if (light.isAmbientLight) ambient.add(light.color.clone().multiplyScalar(intensity));
    else if (light.isDirectionalLight) {
      if (light.target.parent === null && light.target.matrixWorldAutoUpdate)
        light.target.updateMatrixWorld();
      const d = pos.sub(lightPosition(light.target, fast)).normalize();
      if (!d.lengthSq()) fail('directional light coincides with target');
      if (light !== sun) {
        // -2 selects an unshadowed, distant constant source in the bridge.
        data.push(color, intensity, d.x, d.y, d.z, -2);
        continue;
      }
      data.splice(22, 5, color, intensity, d.x, d.y, d.z);
      if (light === caster) {
        const shadow = light.shadow;
        const { x, y } = shadow.mapSize;
        if (x !== y || !Number.isSafeInteger(x) || x < 1)
          fail('expected a positive square shadow map');
        shadow.camera.updateProjectionMatrix();
        shadow.updateMatrices(light);
        data.splice(
          33,
          20,
          x,
          shadow.bias,
          shadow.normalBias,
          shadow.intensity,
          ...clipMatrix(shadow.camera),
        );
      }
    } else if (light.isHemisphereLight) {
      if (hemi || pos.y <= 0 || pos.x !== 0 || pos.z !== 0) fail('use one +Y hemisphere light');
      hemi = true;
      data.splice(27, 3, color, light.groundColor.getHex(), intensity);
    } else if (light.isSpotLight) {
      const { distance, angle, penumbra, decay, target } = light;
      if (!(angle > 0 && angle <= Math.PI / 2)) fail('SpotLight.angle must be in (0, PI/2]');
      if (!(penumbra >= 0 && penumbra <= 1)) fail('SpotLight.penumbra must be in [0, 1]');
      if (![intensity, distance, decay].every((n) => Number.isFinite(n) && n >= 0))
        fail('SpotLight intensity, distance and decay must be finite and nonnegative');
      if (!target?.isObject3D) fail('SpotLight.target must be an Object3D');
      if (target.parent === null && target.matrixWorldAutoUpdate) target.updateMatrixWorld();
      const aim = lightPosition(target, fast);
      if (pos.equals(aim) || !Number.isFinite(pos.distanceToSquared(aim)))
        fail('SpotLight needs a finite position and distinct finite target');
      const projected = light.map?.image?.width && light.map.image.height;
      const casts = light === caster;
      if (projected || casts) {
        const shadow = light.shadow;
        const { x, y } = shadow.mapSize;
        if (x !== y || !Number.isSafeInteger(x) || x < 1)
          fail('SpotLight.castShadow needs a positive square map');
        shadow.updateMatrices(light);
        const mode = projected ? (light.map.flipY ? 1 : 2) : 0;
        const size = casts ? Math.min(x, 2048) : 0;
        data.splice(
          33,
          20,
          -(4096 * mode + size),
          shadow.bias,
          shadow.normalBias,
          casts ? shadow.intensity : 0,
          ...clipMatrix(shadow.camera),
        );
      }
      // Negative -(rgb+1) tags two six-word rows. Even white is exact in f32.
      data.push(-1 - color, intensity, pos.x, pos.y, pos.z, distance);
      data.push(aim.x, aim.y, aim.z, angle, penumbra, decay);
    } else if (light.isPointLight) {
      if (light.distance < 0) fail('PointLight.distance must be nonnegative');
      if (light.decay !== 2) fail('only inverse-square point lights are supported');
      data.push(color, intensity, pos.x, pos.y, pos.z, light.distance);
    } else fail('unsupported light ' + light.type);
  }
  const strength = Math.max(ambient.r, ambient.g, ambient.b);
  if (strength > 0) {
    data[20] = ambient.multiplyScalar(1 / strength).getHex();
    data[21] = strength;
  }
  return data;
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
function syncEnvironment(resources, backend, scene, counters, objects) {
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
      if (!m?.isMeshStandardMaterial) continue;
      if (m.transmission > 0) transmitting = true;
      const input = m.envMap;
      if (!input) {
        implicit = true;
        continue;
      }
      if (!sharedProbe(m, scene, backend)) continue;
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
  const map = panorama(sourceMap);
  const hdr = map?.type === HalfFloatType;
  if (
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
    if (map) counters.environmentMap = 'pending';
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
  let current = resources.light('environment');
  if (
    !current ||
    current.source !== source ||
    current.version !== source.version ||
    current.image !== image ||
    current.hdr !== hdr ||
    (hdr && transmitting && !current.transmitting) ||
    current.srgb !== srgb ||
    current.flipY !== flipY
  ) {
    let bytes;
    if (hdr) {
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
      backend.environment_hdr(width, height, bytes, flipY, transmitting);
    } else {
      const pixels8 = pixels(map);
      bytes = pixels8[2];
      backend.environment_image(pixels8[0], pixels8[1], bytes, srgb, flipY);
    }
    current = {
      source,
      version: source.version,
      image,
      srgb,
      flipY,
      hdr,
      transmitting,
    };
    counters.transferCalls++;
    counters.textureUploads++;
    counters.textureBytes += bytes.byteLength;
    counters.environmentBakes++;
  } else counters.textureReuses++;
  resources.trackLight('environment', sourceMap, backend, current);
  if (current.intensity !== intensity || current.yaw !== yaw) {
    backend.environment_light(intensity, yaw);
    current.intensity = intensity;
    current.yaw = yaw;
    counters.transferCalls++;
  }
  counters.environmentMap = hdr ? 'equirectangular-hdr' : 'equirectangular';
  counters.environmentIntensity = intensity;
}

export function sceneView(resources, backend, scene, camera, background, lights, shadows, objects, fast, counters) {
  const { sun, projector, caster } = selectLights(lights, shadows);
  if (projector?.isSpotLight) syncProjector(resources, backend, lights, projector, counters);
  if (!projector?.map?.image?.width || !projector.map.image.height)
    resources.clearLight('projector', counters);
  const view = viewData(scene, camera, background, lights, sun, caster, fast);
  syncEnvironment(resources, backend, scene, counters, objects);
  return { view, caster };
}
