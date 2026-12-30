// Injected from Playwright, outside the upstream module. No game code is rewritten.
export function clock() {
  const queue = new Map();
  let n = 0,
    t = 0,
    seed = 314159,
    started = false;
  Math.random = () => {
    if (!started && new Error().stack.split('\n')[2]?.includes('.html:')) {
      seed = 314159;
      started = true;
    }
    return (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  };
  performance.now = () => t;
  Date.now = () => Math.floor(t);
  window.requestAnimationFrame = (fn) => {
    queue.set(++n, fn);
    return n;
  };
  window.cancelAnimationFrame = (id) => queue.delete(id);
  window.pending = () => queue.size;
  window.tick = 0;
  window.advance = (step = true) => {
    if (step) t = (++window.tick * 1000) / 60;
    const todo = [...queue.values()];
    queue.clear();
    for (const fn of todo) fn(t);
  };
  const get = HTMLCanvasElement.prototype.getContext;
  window.contexts = new Set();
  HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
    window.contexts.add(kind);
    return get.call(this, kind, ...args);
  };
}
// QuickJS supplies its bundled core so the same observers install synchronously.
export async function observe({ web, checkRay, core, onDemand, bloom, effect }) {
  const T = core ?? (await import('three'));
  let view,
    scene,
    camera,
    passes = 0,
    targets = 0,
    filterTargets = 0,
    weights = [],
    layers = [];
  let composer, cameraStats, pipeline, reflectionControl;
  if (effect === 'ssr') {
    const { RenderPipeline } = core ?? (await import('three/webgpu'));
    const original = RenderPipeline.prototype.render;
    RenderPipeline.prototype.render = function (...args) {
      pipeline = this;
      return original.apply(this, args);
    };
    if (web)
      reflectionControl =
        core?.controls ?? (await import('three/addons/inspector/Inspector.js')).controls;
  }
  let dispatches = 0;
  const Renderer = web ? T.TideRenderer : T.WebGPURenderer;
  if (Renderer?.prototype.compute) {
    const compute = Renderer.prototype.compute;
    Renderer.prototype.compute = function (...args) {
      dispatches++;
      return compute.apply(this, args);
    };
  }
  // UUIDs allocated by each renderer consume different amounts of random
  // input between startup and an interactive command. Re-seed only that
  // command, then restore the animation stream. Compare all light poses.
  window.withInputSeed = (fn) => {
    const save = Math.random;
    let seed = 314159;
    Math.random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
    try {
      return fn();
    } finally {
      Math.random = save;
    }
  };
  window.addPointLights = async (count) => {
    const entry = web
      ? (await import('three/addons/inspector/Inspector.js')).controls.get('addLight')
      : view.inspector.parameters.groups
          .flatMap((g) => g.objects)
          .find((p) => p.key === 'addLight');
    window.withInputSeed(() => {
      for (let i = 0; i < count; i++) entry.object.addLight();
    });
  };
  if (bloom) {
    const { EffectComposer } =
      core ?? (await import('three/addons/postprocessing/EffectComposer.js'));
    const original = EffectComposer.prototype.render;
    EffectComposer.prototype.render = function (...args) {
      composer = this;
      return original.apply(this, args);
    };
  }
  // Re-render the same pose. Use parameter changes rather than replacing
  // the official scene or advancing animation to exercise the HDR chain.
  window.renderVariant = (variant) => {
    if (window.tick !== 12) throw Error('Expected a fixed pose');
    if (variant === 'flat' || variant === 'brighter') {
      const old = new Map();
      scene.traverseVisible((o) => {
        const m = o.material;
        if (m?.bumpMap && !old.has(m)) old.set(m, m.bumpScale);
      });
      if (!old.size) throw Error('Expected height maps');
      const exposure = view.toneMappingExposure;
      try {
        if (variant === 'flat') for (const [m] of old) m.bumpScale = 0;
        else view.toneMappingExposure = exposure * 2;
        view.render(scene, camera);
        return {
          tick: window.tick,
          bumpScale: [...old.keys()].map((m) => m.bumpScale),
          exposure: view.toneMappingExposure,
        };
      } finally {
        for (const [m, v] of old) m.bumpScale = v;
        view.toneMappingExposure = exposure;
      }
    }
    if (variant === 'noao') {
      const old = new Map();
      scene.traverseVisible((o) => {
        const m = o.material;
        if (m?.aoMap && !old.has(m)) old.set(m, m.aoMapIntensity);
      });
      if (!old.size) throw Error('No AO maps in the scene');
      try {
        for (const [m] of old) m.aoMapIntensity = 0;
        view.render(scene, camera);
        return { tick: window.tick, aoMapIntensity: 0 };
      } finally {
        for (const [m, value] of old) m.aoMapIntensity = value;
      }
    }
    if (['clear', 'haze', 'wind'].includes(variant)) {
      const u = scene.children.find((o) => o.isSky)?.material.uniforms;
      if (!u) throw Error('No procedural sky');
      // Leave the PMREM snapshot untouched so only the visible sky changes.
      const patch =
        variant === 'clear'
          ? { cloudCoverage: 0 }
          : variant === 'wind'
            ? { time: 83 }
            : { mieCoefficient: 0.009, mieDirectionalG: 0.85, rayleigh: 1.1 };
      const old = Object.entries(patch).map(([k, v]) => [k, u[k].value, v]);
      try {
        for (const [k, , v] of old) u[k].value = v;
        view.render(scene, camera);
        return { tick: window.tick, ...Object.fromEntries(old.map(([k]) => [k, u[k].value])) };
      } finally {
        for (const [k, v] of old) u[k].value = v;
      }
    }
    if (['rough', 'thick', 'dispersion'].includes(variant)) {
      const m = scene.children.find((o) => o.material?.transmission > 0)?.material;
      if (!m) throw Error('Missing refractive surface');
      const saved = {
        ior: m.ior,
        thickness: m.thickness,
        roughness: m.roughness,
        dispersion: m.dispersion,
      };
      try {
        if (variant === 'rough') m.roughness = 0.45;
        else {
          m.ior = 1.5;
          m.thickness = 5;
          m.dispersion = variant === 'dispersion' ? 5 : 0;
        }
        m.needsUpdate = true;
        view.render(scene, camera);
        return {
          tick: window.tick,
          ior: m.ior,
          thickness: m.thickness,
          roughness: m.roughness,
          dispersion: m.dispersion,
        };
      } finally {
        Object.assign(m, saved);
        m.needsUpdate = true;
      }
    }
    if (effect !== 'strength' || !composer) throw Error('Expected the captured bloom scene');
    const p = composer.passes[1],
      tints = p.bloomTintColors;
    const old = [p.threshold, p.radius, view.toneMapping, view.toneMappingExposure];
    const saved = tints.map((t) => t.clone());
    try {
      if (variant === 'threshold') p.threshold = 0.25;
      else if (variant === 'tint') {
        p.radius = 0.8;
        tints.forEach((t, i) => t.set(1 - i * 0.2, 0.25, 0.2 + i * 0.2));
      } else if (variant === 'neutral') {
        view.toneMapping = T.NeutralToneMapping;
        view.toneMappingExposure = 0.8;
      } else throw Error('Unknown Bloom variation');
      composer.render(0);
      return {
        tick: window.tick,
        threshold: p.threshold,
        radius: p.radius,
        tint: tints.map((t) => t.toArray()),
        toneMapping: view.toneMapping,
        exposure: view.toneMappingExposure,
      };
    } finally {
      [p.threshold, p.radius, view.toneMapping, view.toneMappingExposure] = old;
      tints.forEach((t, i) => t.copy(saved[i]));
    }
  };
  // Draw again at the current clock and pose. Do not advance the upstream
  // simulation, alter its input sequence or leave the material disabled.
  window.withoutEffect = () => {
    if (effect === 'bokeh' || effect === 'persistence' || effect === 'stylize') {
      const affected = composer.passes.slice(1, -1);
      const saved = affected.map((p) => p.enabled);
      if (!affected.length) throw Error('Expected at least one color pass');
      try {
        for (const pass of affected) pass.enabled = false;
        composer.render(0);
      } finally {
        affected.forEach((p, i) => (p.enabled = saved[i]));
      }
      return;
    }
    if (effect === 'ssr') {
      const slot = web
        ? reflectionControl.get('intensity')
        : view.inspector.parameters.groups
            .flatMap((g) => g.objects)
            .find((x) => x.key === 'intensity');
      const saved = slot.object.intensity;
      const change = (value) => {
        if (web) {
          slot.object.intensity = value;
          slot.change(value);
        } else {
          slot.object.intensity = value;
          slot.editor._onChangeFunction(value);
        }
      };
      try {
        change(0);
        if (web) pipeline.render();
        else window.advance(false);
      } finally {
        change(saved);
      }
      return;
    }
    if (effect === 'gaussianBlur' || effect === 'sobel') {
      if (!targets || !view || !scene || !camera) throw Error('Missing offscreen scene pass');
      return view.render(scene, camera);
    }
    const old = new Map();
    const set = (obj, value) => {
      obj[effect === 'lightShadows' ? 'castShadow' : effect] = value;
      if (obj.isMaterial) obj.needsUpdate = true;
    };
    const mute = (obj) => {
      if (effect === 'lightShadows') {
        if (obj?.castShadow && !old.has(obj)) {
          old.set(obj, true);
          set(obj, false);
        }
        return;
      }
      if (obj?.[effect] && !old.has(obj)) {
        old.set(obj, obj[effect]);
        set(obj, obj[effect]?.isTexture ? null : typeof obj[effect] === 'boolean' ? false : 0);
      }
    };
    try {
      if (effect === 'localClippingEnabled') mute(view);
      else if (bloom && effect === 'strength') mute(composer.passes[1]);
      else
        scene.traverseVisible((o) => {
          if (effect === 'lightShadows') {
            if (o.isLight) mute(o);
          } else if (effect === 'castShadow') {
            if (o.isPointLight) mute(o);
          } else if (o.isMesh || o.isPoints) mute(o.material);
        });
      if (!old.size) throw Error('No active ' + effect);
      if (bloom) composer.render(0);
      else view.render(scene, camera);
    } finally {
      for (const [obj, v] of old) set(obj, v);
    }
  };
  function visit(r, s, c) {
    if (s.isQuadMesh && r.getRenderTarget()) filterTargets++;
    if (!s.isScene || s.isQuadMesh) return;
    // WebGPU calls Scene.onBeforeRender again from inside its shadow
    // prepasses. Record the active scene camera, never the light's view.
    if (r.isWebGPURenderer && r.getRenderTarget()) {
      let shadow = false;
      s.traverseVisible((o) => {
        if (o.shadow?.camera === c) shadow = true;
      });
      if (shadow) return;
    }
    // Postprocessing passes render fullscreen quads. Keep the world camera.
    if (bloom && s.children?.[0]?.material?.isShaderMaterial) return;
    if (!web && r.isWebGPURenderer && r.inspector?.domElement?.style)
      r.inspector.domElement.style.setProperty('display', 'none', 'important');
    layers.push(s);
    view = r;
    scene = s;
    camera = c;
    passes++;
    if (r.getRenderTarget()) targets++;
  }
  const update = T.AnimationMixer.prototype.update;
  T.AnimationMixer.prototype.update = function (...args) {
    const value = update.apply(this, args);
    weights = this._actions.map((a) => +a.getEffectiveWeight().toFixed(3));
    return value;
  };
  if (web) {
    const orig = T.TideRenderer.prototype.render;
    T.TideRenderer.prototype.render = function (s, c) {
      const before = passes;
      visit(this, s, c);
      const result = orig.call(this, s, c);
      if (passes !== before) cameraStats = this.info.tide;
      return result;
    };
  } else {
    const orig = T.Scene.prototype.onBeforeRender;
    T.Scene.prototype.onBeforeRender = function (r, s, c, ...args) {
      if (s?.isScene) visit(r, s, c);
      return orig.call(this, r, s, c, ...args);
    };
  }
  // The glTF example enters its animation loop before the model load and
  // compileAsync finish. Observe the scene once at time zero, then wait for
  // the loader's own scene.add() and camera fit without advancing the clock.
  window.modelReady = () => {
    if (!scene) window.advance(false);
    if (!scene?.environment || !scene.background?.isTexture) return false;
    let loaded = false;
    scene.traverseVisible((o) => {
      if (o.isMesh && o.geometry.attributes.position.count > 0) loaded = true;
    });
    return loaded;
  };
  window.redraw = () => {
    if (view) view.render(scene, camera);
    else window.dispatchEvent(new Event('resize'));
  };
  let pointer;
  document.addEventListener('pointermove', (e) => {
    pointer = [e.clientX, e.clientY];
  });
  window.sample = (count) => {
    for (let i = 0; i < count; i++) {
      passes = targets = filterTargets = 0;
      layers = [];
      window.advance();
      if (onDemand && !passes) window.redraw();
    }
    if (!view || !passes) throw Error('No scene render');
    const f = new T.Frustum().setFromProjectionMatrix(
      new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      camera.coordinateSystem,
    );
    const items = [],
      spots = [];
    scene.traverseVisible((o) => {
      if (o.isMesh) items.push(o);
      if (o.isSpotLight) spots.push(o);
    });
    const sprites = [],
      points = [],
      lights = [];
    for (const layer of layers)
      layer.traverseVisible((o) => {
        if (o.isSprite) sprites.push(o);
        if (o.isPoints) points.push(o);
        if (o.isPointLight) lights.push(o);
      });
    let primary;
    scene.traverseVisible((o) => {
      if (!primary && (o.isMesh || o.isLine)) primary = o;
    });
    const m = items.find((o) => o.isInstancedMesh);
    const {
      instances,
      culled,
      gpuSkins,
      physicalApproximations,
      environmentApproximations,
      environmentMap,
    } = view.info.tide || {};
    const rounded = (m) => m.elements.map((n) => +n.toFixed(5));
    let pick, pickedColor;
    if (pointer && checkRay) {
      const ray = new T.Raycaster();
      ray.setFromCamera(
        new T.Vector2(
          (pointer[0] * 2) / window.innerWidth - 1,
          1 - (pointer[1] * 2) / window.innerHeight,
        ),
        camera,
      );
      const [hit] = ray.intersectObjects(items, false);
      pick = hit ? (hit.instanceId ?? items.indexOf(hit.object)) : -1;
      if (m?.instanceColor && hit?.instanceId != null) {
        const color = new T.Color();
        m.getColorAt(hit.instanceId, color);
        pickedColor = color.getHex();
      }
    }
    const bones = items.find((o) => o.isSkinnedMesh)?.skeleton.bones;
    const joint = bones?.[Math.floor(bones.length / 2)]?.matrixWorld;
    return {
      tick: window.tick,
      dispatches,
      samples: cameraStats?.samples,
      transmissionBatches: cameraStats?.transmissionBatches,
      transmissionLayers: cameraStats?.transmissionLayers,
      transparentDoublePasses: cameraStats?.transparentDoublePasses,
      motionDraws: pipeline?.info?.motionDraws,
      motionFallback: pipeline?.info?.motionFallback,
      filterTargets: pipeline ? filterTargets : undefined,
      reflectionPath: pipeline?.info?.reflection,
      reflectionFilter: pipeline?.info?.antialias,
      sampleOrigin: cameraStats?.sampleOrigin,
      nodeSurfaceMeshes: cameraStats?.nodeSurfaceMeshes,
      nodeProgramMeshes: cameraStats?.nodeProgramMeshes,
      environmentBakes: cameraStats?.environmentBakes,
      nodeShaderMeshes: cameraStats?.nodeShaderMeshes,
      alphaToCoverage: cameraStats?.alphaToCoverage,
      dynamicPoints: view.info.tide?.dynamicPoints,
      particles: sprites.reduce((n, s) => n + (s.count ?? 1), 0),
      clipping: !!view.localClippingEnabled,
      localPlanes: items.reduce((n, o) => n + (o.material?.clippingPlanes?.length ?? 0), 0),
      marker: items
        .find((o) => o.material.isMeshNormalMaterial)
        ?.position.toArray()
        .map((n) => +n.toFixed(3)),
      count: m?.count,
      firstInstance: m && Array.from(m.instanceMatrix.array.slice(0, 16), (n) => +n.toFixed(4)),
      normals: items.filter((o) => o.material.isMeshNormalMaterial).length,
      lines: layers.reduce((total, layer) => {
        layer.traverseVisible((o) => {
          if (o.isLineSegments)
            total += Math.min(o.geometry.drawRange.count, o.geometry.attributes.position.count) / 2;
        });
        return total;
      }, 0),

      sprites: sprites.length,
      spriteMaps: sprites.filter((o) => o.material.map?.image?.width).length,
      spriteAngle: sprites[1]?.material.rotation,
      points: points.reduce(
        (n, o) => n + Math.min(o.geometry.drawRange.count, o.geometry.attributes.position.count),
        0,
      ),
      pointMaps: points.filter((o) => o.material.map?.image?.width).length,
      pointLights: lights.length,
      lightState: lights.map((o) => [
        o.color.getHex(),
        o.intensity,
        ...o.position.toArray().map((x) => +x.toFixed(4)),
      ]),
      lightX: lights[0] && +lights[0].position.x.toFixed(4),
      casters: lights.filter((o) => o.castShadow).length,
      receivers: items.filter((o) => o.receiveShadow).length,
      physical: items.filter((o) => o.material?.isMeshPhysicalMaterial).length,
      clearcoatNormals: items.filter((o) => o.material?.clearcoatNormalMap?.image?.width).length,
      baseNormals: items.filter((o) => o.material?.normalMap?.image?.width).length,
      glass: items.filter((o) => o.material?.transmission > 0 && o.material?.alphaMap?.image?.width)
        .length,
      probeFaces: (scene.environment ?? scene.background)?.isCubeTexture
        ? (scene.environment ?? scene.background).images.filter(
            (im) => (im?.image ?? im)?.width > 0,
          ).length
        : 0,
      raw: items.filter((o) => o.material?.isRawShaderMaterial).length,
      bumpMaps: items.filter((o) => o.material?.bumpMap?.image?.width).length,
      reflective: items.filter((o) => o.material?.envMap).length,
      animated: weights.some((x) => x > 0),
      viewMatrix: rounded(camera.matrixWorldInverse),
      // Normalize WebGPU z = [0,1] back to the Three WebGL clip convention.
      projectionMatrix: rounded(
        camera.coordinateSystem === T.WebGPUCoordinateSystem
          ? new T.Matrix4()
              .set(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 2, -1, 0, 0, 0, 1)
              .multiply(camera.projectionMatrix)
          : camera.projectionMatrix,
      ),
      height: view.domElement.height,
      aspect: camera.aspect,
      shaderTime: Number.isFinite(primary?.material?.uniforms?.time?.value)
        ? +primary.material.uniforms.time.value.toFixed(9)
        : undefined,
      lobes: ['sheen', 'iridescence', 'anisotropy', 'dispersion'].map(
        (k) => items.filter((o) => o.material?.[k] > 0).length,
      ),
      pose: primary && rounded(primary.matrixWorld),
      morph: primary?.morphTargetInfluences?.map((x) => +x.toFixed(6)),
      rotationX: items[0]?.rotation.x,
      pick,
      pointer,
      pickedColor,
      joint: joint && rounded(joint),
      background: !!scene.background?.isTexture,
      contexts: [...window.contexts],
      camera: camera.position
        .toArray()
        .map((n) => n.toFixed(4))
        .join(','),
      width: view.domElement.width,
      passes,
      targets,
      weights,
      calls: view.info.render.calls,
      triangles: view.info.render.triangles,
      meshes: items.length,
      mapCount: items.filter((o) => o.material.map?.image?.width > 0).length,
      visible: items.filter((o) => f.intersectsObject(o)).length,
      vertices: items.reduce((v, o) => v + o.geometry.attributes.position.count, 0),
      skinned: items.filter((o) => o.isSkinnedMesh).length,
      spots: spots.length,
      spotState: spots.map((o) =>
        [...o.position.toArray(), o.angle, o.penumbra].map((x) => +x.toFixed(4)),
      ),
      transmissive: items.filter((o) => o.material?.transmission > 0).length,
      spotX: spots[0]?.position.x,
      colors: m?.instanceColor?.version ?? 0,
      highlight: items.findIndex((o) => o.material.emissive?.getHex() === 0xff0000),
      env: !!scene.environment,
      instances,
      culled,
      gpuSkins,
      physicalApproximations,
      environmentApproximations,
      environmentMap,
      warnings: view.info.warnings?.slice(0, 4),
    };
  };
}
