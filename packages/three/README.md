# @tide3d/three

Run Three.js r188 scene code on Tide3D's Rust / Wasm / WebGPU renderer. The package ships the original Three.js core under its MIT license. It keeps the JS scene graph, math, raycaster, controls and animation loop on the host. Tide3D owns the GPU resources, culling, draw calls and shading. The name `WebGLRenderer` is an alias of `TideRenderer`. It never opens a WebGL context.

The same JS and TS scene entry can run in a [native QuickJS host](https://github.com/wgqqqqq/tide3d/tree/main/tools/three/native) on macOS, iOS and Android. This npm tarball contains the browser adapter. The repository supplies the native build tools and Rust library.

## Existing browser project

Serve `tide3d-three/` next to your HTML over HTTPS or localhost. Keep the Wasm file beside `backend.js` with MIME type `application/wasm`. Change the exact `three` mapping and leave the r188 add-on prefix alone. No change is needed to `import * as THREE from 'three'`.

```html
<script type="importmap">
{
  "imports": {
    "three": "./tide3d-three/index.js",
    "three/addons/": "./examples/jsm/"
  }
}
</script>
```

## JavaScript or TypeScript

Install the local tarball with `npm install ./tide3d-three-0.2.0.tgz`. The package includes declarations and references the matching `@types/three`. For a new project import the package directly.

```js
import * as THREE from '@tide3d/three';

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 100);
camera.position.z = 3;
const mesh = new THREE.Mesh(
  new THREE.BoxGeometry(),
  new THREE.MeshBasicMaterial({ color: 0x13b9ff }),
);
scene.add(mesh);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);
renderer.setAnimationLoop(() => {
  mesh.rotation.y += 0.01;
  renderer.render(scene, camera);
});
```

Existing Vite projects can keep `import * as THREE from 'three'` using an exact alias. This leaves `three/addons/…` available from a matching Three.js install. Exclude both specifiers from prebundling to preserve the relative Wasm URL. For a direct package import without an alias, exclude `@tide3d/three`.

```js
export default {
  resolve: { alias: [{ find: /^three$/, replacement: '@tide3d/three' }] },
  optimizeDeps: { exclude: ['three', '@tide3d/three'] },
};
```

### Node materials and TSL

For the [WebGPU examples](../../tools/three/official/README.md), import `WebGPURenderer` and node materials from `@tide3d/three/webgpu`. The `@tide3d/three/tsl` subset builds the same expressions on WebGPU and QuickJS. Standard, Physical and Phong surface graphs share wgpu lighting and shadow passes. Check `renderer.info.tide.nodeSurfaceMeshes` for these draws. `nodeProgramMeshes` counts draws using a fragment program, including direct output processing. Separate GLSL draws count toward `nodeShaderMeshes`.

```ts
import { MeshStandardNodeMaterial } from '@tide3d/three/webgpu';
import { color, fract, positionWorld, texture, uniform } from '@tide3d/three/tsl';

// Supply a UV0 color map and a linear packed occlusion/roughness/metalness map.
const tint = color('#50cab9');
const finish = uniform(0.75);
const stripe = fract(positionWorld.x.mul(2)).smoothstep(0.1, 0.9);
const material = new MeshStandardNodeMaterial({
  colorNode: texture(albedo).mul(tint),
  roughnessNode: texture(orm).g.mul(finish).mul(stripe.mix(0.5, 1)),
  metalnessNode: texture(orm).b,
});
mesh.material = material;
mesh.castShadow = mesh.receiveShadow = true;
renderer.shadowMap.enabled = true;
sun.castShadow = true;
finish.value = 0.5; // Live on the next render, including when the material is shared.
```

- The renderer folds uniform arithmetic and single UV0 map products into ordinary slots when possible. A direct color map uses RGBA, opacity and roughness use G, and metalness uses B. Each node replaces its ordinary inputs. Clearing it restores the material fields.
- More general `colorNode`, `opacityNode`, `roughnessNode` and `metalnessNode` expressions can read UV0, world position, the geometry normal, camera position, time, uniforms and texture channels. Use `normalMap(texture(map), scale)` for tangent-space normals. Standard supports `scene.environment` as well. For a procedural shadow cutout, supply alpha in `colorNode` and set `alphaTest`. As in r188, the program reads `colorNode.a` in both passes and applies `opacityNode` in the camera pass.
- On Standard and Basic node materials, `positionNode` returns a local-space position. The same expression can drive a lit surface and its unlit ID pass. Vertex expressions can use UV0 with vertex colors and cannot sample textures or use `frontFacing`. On Standard, use `worldNormalNode` for a world-space normal, `emissiveNode` for additional linear radiance and `directGainNode` / `indirectGainNode` for RGB multipliers. A scalar `planarReflectionNode` blends the horizontal mirror supplied by `RenderPass.planarReflection` into indirect specular lighting. See [Meridian](../../examples/cinematic-lab/main.ts).
- A material can use up to 48 instructions before lighting and another 48 in `outputNode`. The view has room for 128 vec4 rows, one per instruction plus one per literal or uniform and one header for each program with an output stage. Reuse an expression object or `toVar()` to share registers within a stage. Material variants can reference a shared program and its uniforms. Programs reuse the UV0 base sampler and, for Standard, the linear roughness sampler. A map can occupy a replaced slot or read the existing texture there. The normal map uses a separate sampler. Changing a uniform updates the view without uploading geometry or texture pixels.
- `Fn(() => expression)()` builds a reusable expression. Use `positionLocal.toVar()` for a local vector and `p.xz.addAssign(offset)` to update selected components. On Standard, Physical and Phong surfaces, `mx_fractal_noise_float(p, 3)` and `mx_fractal_noise_vec3(p, 3)` sample 3D MaterialX noise with 1–8 constant octaves. Two-component coordinates use zero for Z.
- A scalar test such as `material.maskNode = positionLocal.y.greaterThan(0)` discards fragments outside the mask. WebGPU uses this mask for shadows unless `maskShadowNode` overrides it. The r188 `WebGLRenderer.setNodesHandler()` path uses a separate depth material and does not inherit the camera mask. WebGPU also accepts `scene.backgroundNode = color(0x223344)` without a background texture.
- Operations include `atan(y, x)`, `and`, `or`, `not`, `select`, `fract`, `floor`, `ceil`, `sqrt`, `pow2`, `dot`, `length`, `saturate`, `mix`, `step`, `smoothstep` and remapping. The `range` subset for instanced color and metalness uses the per-instance path.
- A simple Phong graph under direct lights can use a dedicated shader. For `bumpMap`, custom UV coordinates or graphs exceeding the surface program budget, the GLSL translator can handle some Basic, Standard and Phong materials. It approximates Blinn–Phong or GGX under ambient, directional and point lights. Unsupported shadows and environment lighting raise an error. `MeshBasicNodeMaterial` accepts `colorNode` and `outputNode`. Read `output.rgb` and `output.a` only from `outputNode`.
- The [three-way GPU check](../../tools/three/reference/node-surfaces.mjs) verifies two active fragment programs, a texture and procedural cutout, shadow casting and receiving, environment lighting, live tint changes and control flow with a variable threshold.
- Use a direct texture on a mesh or render a color expression on a `QuadMesh`. Dispose the quad, source target and material separately. The inspector label records a name only. The upstream inspector UI is unsupported.

```js
import { MeshBasicNodeMaterial, QuadMesh } from '@tide3d/three/webgpu';
import { texture, saturation, uniform } from '@tide3d/three/tsl';

const amount = uniform(0.75);
const color = new MeshBasicNodeMaterial();
color.colorNode = saturation(texture(target.texture).rgb, amount);
const quad = new QuadMesh(color);
renderer.setRenderTarget(null);
quad.render(renderer);
```

#### Shadows and output programs

Set `receivedShadowPositionNode` to a world-space vec3 to change the position used for shadow lookup. This leaves the geometry, light attenuation and caster unchanged. Use `outputNode` for a linear RGBA expression after lighting and fog, before tone mapping. Only the camera and color capture passes evaluate this stage.

```ts
import { DoubleSide, MeshPhysicalNodeMaterial } from '@tide3d/three/webgpu';
import { Fn, If, color, frontFacing, output, positionWorld, vec3, vec4 } from '@tide3d/three/tsl';

const material = new MeshPhysicalNodeMaterial({ side: DoubleSide, clearcoat: 0.7 });
material.receivedShadowPositionNode = positionWorld.add(vec3(0.05, 0, 0));
material.outputNode = Fn(() => {
  If(frontFacing.not(), () => output.assign(vec4(color('#ee7844'), 1)));
  return output;
})();
```

Within `Fn`, `If` can update local variables and `output`, including component assignments. Each call captures its own result. Conditions are scalar and compile to selections, so both expressions may run. Keep side effects and storage writes out of material branches. Physical materials use the [same PBR inputs and limits](PBR.md) as the built-in physical surface.

#### Branches and bounded loops

```ts
import { Break, Continue, Fn, If, Loop, float, uniform, uv } from '@tide3d/three/tsl';

const cutoff = uniform(3);
material.roughnessNode = Fn(() => {
  const finish = float(0.2).toVar();
  const limit = uv().x.mul(cutoff);
  Loop(3, ({ i }) => {
    If(float(i).lessThan(1), () => { Continue(); })
      .ElseIf(float(i).greaterThan(limit), () => { Break(); });
    finish.addAssign(0.25);
  });
  return finish;
})();
```

`If(test, body).ElseIf(test, body).Else(body)` evaluates scalar predicates in order. Only matching writes take effect. `Continue()` skips subsequent writes for that fragment during this iteration. `Break()` also suppresses future iterations of the innermost loop. These operations lower to selections in the same material graph, so they do not guarantee cheaper GPU execution.

`Loop` expands a constant count or a single integer range while building the graph. For example, `Loop({ name: 'j', start: 5, end: 1, condition: '>=', update: 2 }, ({ j }) => { ... })` visits 5, 3 and 1. Indices use floating-point arithmetic in the material. Keep graph-building callbacks free of JavaScript side effects. Up to 32 iterations may expand across one outer `Fn`, including nested loops. The existing shader instruction budget still applies. Use a uniform inside the body for dynamic decisions. Dynamic loop bounds, storage writes in material loops and chained storage branches are unsupported.

Use `Switch(style).Case(1, 2, callback).Default(fallback)` inside `Fn` to share a branch across multiple labels. The first matching case wins. The selector captures the value at entry. Vector comparison results can select individual channels or reduce to a scalar for `If` with `all()` or `any()`.

```ts
import { Fn, Switch, positionWorld, uniform, uv, vec3 } from '@tide3d/three/tsl';

const style = uniform(1);
material.colorNode = Fn(() => {
  const tint = vec3(1).toVar();
  Switch(style)
    .Case(1, 2, () => tint.assign(positionWorld.greaterThan(0.2).select(1, 0.2)))
    .Default(() => tint.assign(uv().greaterThanEqual(0.2).all().select(vec3(0.7), vec3(0.1))));
  return tint;
})();
```

#### Direct output

Use `DirectRenderPipeline` to process an entire canvas with a shared output program in the material shaders. Solid scene backgrounds use a far-plane draw. This path requires the strict WebGPU renderer and an initialized device. It rejects texture backgrounds, custom shaders, per-material `outputNode`, transmission, cube reflection modes and normal debug materials. Transparent colors blend after processing.

```ts
import { DirectRenderPipeline } from '@tide3d/three/webgpu';
import { output, saturation, uniform, vec4 } from '@tide3d/three/tsl';

await renderer.init();
const amount = uniform(0.5);
const pipeline = new DirectRenderPipeline(renderer, vec4(saturation(output.rgb, amount), output.a));
pipeline.render(scene, camera);
```

Run `node --test packages/three/{node-surfaces,compute-nodes}.test.mjs` for graph and packet checks. Run `cargo test --locked -p tide3d --test three_shadows node_ -- --ignored` on a GPU to verify front and back faces, clipping by local position, live saturation and a displaced point-light shadow.

### Per-instance TSL compute

Use the same `@tide3d/three/webgpu` or `@tide3d/three/tsl` namespace for the compute graph and the sprite material. The following uses an initialized `WebGPURenderer`, `scene` and `camera`.

```ts
import * as T from '@tide3d/three/webgpu';

const count = 256;
const centers = T.instancedArray(count, 'vec3');
const colors = T.instancedArray(count, 'vec3');
const seed = T.Fn(() => {
  const p = centers.element(T.instanceIndex);
  p.x = T.instanceIndex.mod(16).sub(7.5);
  p.y = T.instanceIndex.div(16).sub(7.5);
  colors.element(T.instanceIndex).assign(T.vec3(1, T.hash(T.instanceIndex), .25));
})().compute(count);
const material = new T.SpriteNodeMaterial();
material.positionNode = centers.toAttribute();
material.colorNode = colors.element(T.instanceIndex);
material.scaleNode = T.uniform(.4);
material.opacityNode = T.shapeCircle();
material.transparent = true;
material.alphaToCoverage = true;
const field = new T.Sprite(material);
field.count = count;
field.frustumCulled = false;
scene.add(field);
renderer.compute(seed);
renderer.render(scene, camera);
```

Each `compute` snapshots the uniforms. Up to 64 dispatches are fused in submission order on the next draw, with one invocation per index. The device keeps the state arrays resident and writes the billboard matrices and colors directly. Define all passes before the first draw and use one renderer and one sprite material per connected set of arrays. Call `material.dispose()` on teardown.

This path supports equal-sized, per-index `vec3` arrays with assignment, `If` and a subset of arithmetic expressions. Use world-space centers, a uniform scalar size, a color array (optionally multiplied by `uv()`) and circular coverage. Tint is quantized to RGB8. With 4× MSAA and `alphaToCoverage`, `shapeCircle()` smooths the squared radius over its screen-space derivative and the GPU masks samples before blending. Other configurations use a binary circle. Each sprite stream has one transparent sort key and keeps its instance order. Transformed sprite hierarchies, other opacity graphs, cross-index reads, storage readback and dispatch while hidden are outside this subset. Use `GpuKernel` for standalone computation.

### Procedural daylight

Use `import { Sky } from '@tide3d/three/addons/objects/Sky.js'` or alias the corresponding three.js addon. Add one visible sky to a perspective scene. Set `sky.material.uniforms.sunPosition.value.set(x, y, z)` before capturing `renderer`'s environment with `new PMREMGenerator(renderer).fromScene(sky)`. Assign the returned texture to `scene.environment`. The capture is a snapshot. Recapture when lighting changes, dispose the old probe, and call `sky.dispose()` when done.

The camera shades each background pixel on the GPU. The same atmospheric model bakes six 256 × 256 linear HDR faces for a captured sky. Animating `time`, cloud cover or the sun updates the live background independently of that probe. The snapshot stores 28 floats, with no readable panorama pixels. Check `renderer.info.tide.environmentMap` for `'sky-hdr'` and `environmentBakes` for probe updates. Use a finite camera range. Rayleigh and Mie scattering, absorption, the solar disc and clouds are approximations. The procedural cloud field differs from the noise texture in r188.

For strict TypeScript use `"paths": { "three": ["./node_modules/@tide3d/three/index.d.ts"] }` under `compilerOptions` in the app's `tsconfig.json`. This exposes the supported renderer methods and `renderer.info.tide`. Use bundler module resolution. Avoid mixing multiple core copies in the same graph.

## Runtime behavior

- `setAnimationLoop` waits for Wasm and WebGPU. A direct single-pass `render` before initialization queues the latest view. Start target chains after `renderer.ready` or via `setAnimationLoop`. Await `renderer.ready` to catch startup errors or to submit a single frame explicitly. Call `dispose()` when done.
- Supports perspective and orthographic cameras, nested groups, visible layers, indexed and non-indexed triangle `BufferGeometry`, `Mesh` and `InstancedMesh`. After editing a buffer, set `attribute.needsUpdate = true`. This also applies to `instanceMatrix` and `instanceColor`. Camera changes leave resident instances intact.
- Compatible opaque meshes sharing geometry, map and shading factors batch automatically. Color stays per instance. Use `renderer.info.render.calls` for draws and `renderer.info.tide` for the path, submitted instances, geometry uploads, GPU instance-buffer bytes and visibility dispatches. The byte counter excludes WebAssembly copies, textures and uniforms. Counts are per submitted frame before visibility filtering.
- Use solid backgrounds, linear `Fog`, exponential squared `FogExp2`, ordinary 2D base-color maps, basic, Lambert, toon and standard materials. Phong uses Blinn–Phong direct lighting with linear specular color and shininess. Use the red channel of a linear or sRGB `specularMap` to scale Phong highlights and a tangent-space `normalMap` to perturb the surface. A scene can use up to 255 concurrent material variants.
- Set `scene.background` to an equirectangular RGBA8 or linear RGBA16F panorama for a perspective sky with a finite camera range. For a panorama shared with `scene.environment`, set `scene.backgroundBlurriness` from 0 to 1 to use the filtered sky for both display and refraction. Use ACES, Linear, Reinhard or no tone mapping for this path. The sharp display image fits within 2048 × 1024. Blurred raw panoramas use a separate angular Gaussian. A prefiltered PMREM background selects a GGX mip instead.
- Combine ambient light, oriented hemisphere lights and one primary `DirectionalLight` with up to eight local lights. `PointLight`, [`SpotLight`](../../docs/lighting.md#lights) and additional directional lights share these eight slots. Each directional light uses its own axis. Set `PointLight.decay` to a nonnegative value for custom falloff. See [directional lights and shadows](#directional-lights-and-shadows) for selection and limits.
- Standard materials use RGBA8 UV0 roughness (G) and metalness (B) textures. Use linear data unless your texture is explicitly sRGB. A tangent-space `normalMap` takes priority over a linear `bumpMap`. For a height field, set `material.bumpMap` and adjust `material.bumpScale`. The shader samples the red channel and its screen-space neighbors. Set `scene.environment` to an RGBA8 equirectangular reflection map or a linear RGBA16F equirectangular DataTexture for approximate diffuse and specular lighting. Adjust `scene.environmentIntensity` and `scene.environmentRotation.y` without uploading new pixels. See [surface maps and environment lighting](PBR.md) for limits and tests.
- Use r188's GLTFLoader and AnimationMixer for self-contained, supported GLBs. On WebGPU and native wgpu, standard four-weight skins with normalized weights and normals keep their rest pose resident. Only changed joint matrices cross the bridge on subsequent poses. Morph targets, custom deformation, packed normal/tint combinations and unsupported streams retain the CPU path. Dynamic indexed triangle lists with stable attributes can update indices independently. Observe `gpuSkins`, `poseUpdates`, `poseBytes`, `indexUpdates`, `indexBytes` and `geometryBytes` in `renderer.info.tide`. Geometry bytes include index updates, but exclude joint palettes. Physically based lighting is approximate.
- The browser adapter requires WebGPU. The canvas is opaque and uses sRGB output with optional Linear, Reinhard, ACES filmic or Neutral tone mapping. No raw GL API, general GLSL pipeline, material arrays or multiple independent reflection probes in this adapter yet. Some unsupported combinations throw and some material properties have no effect. Test against your scene before migrating.

### Background images, sprites and transparent draws

Assign an RGBA8 UV0 texture to `scene.background` to fill the camera view. Both orthographic and perspective cameras support this path. The renderer uses the original texture's UV transform, `flipY`, color space and `scene.backgroundIntensity`. A `CanvasTexture` needs a Canvas 2D host. Mark `texture.needsUpdate = true` after painting new pixels. A camera move reuses the texture.

```js
const material = new THREE.SpriteMaterial({
  map: glowTexture,
  color: 0xffb060,
  blending: THREE.AdditiveBlending,
  depthWrite: false,
  opacity: 0.6,
});
const marker = new THREE.Sprite(material);
marker.center.set(0.5, 0);
marker.scale.set(2, 2, 1);
marker.material.rotation = Math.PI / 8;
scene.add(marker);
```

- A `Sprite` follows its parent's world position and scale, always facing the camera. Set `SpriteMaterial.rotation` in radians around `sprite.center`. With `sizeAttenuation = false`, perspective size stays constant with distance. Sprites do not cast shadows. The scene pass reports them in `renderer.info.tide.sprites`.
- Standard transparent draws sort by the nearest group's `renderOrder`, the object's `renderOrder`, back-to-front depth and object ID. Each transparent object has its own draw, even with shared geometry and material. An `InstancedMesh` keeps its original internal instance order. Use `depthWrite: false` for overlapping glows and `depthTest: false` for foreground labels that should ignore scene depth. Normal and additive blending use map alpha and opacity. Opacity and `alphaTest` each have 8-bit precision.
- Canvas camera draws use one sample by default. Set `antialias: true` or `samples: 4` on either renderer for 4× MSAA. `samples: 1` forces single sampling and `samples: 0` follows `antialias`. Offscreen targets select their own count. Use `renderer.info.tide.samples` to check the actual count for the last pass and `renderer.info.tide.alphaToCoverage` for the number of objects using coverage. Standalone shader passes to the canvas, including the final display transfer, are single-sampled.
- A 4× WebGL-compatible camera with built-in surfaces rasterizes from the lower left to match the orientation of WebGL's sample grid. The GPU restores top-left image order after hardware resolve. This uses one extra fullscreen pass and a single-sample image of the same size and format. Mixed custom shader draws and WebGPU cameras keep the native top-left origin. Read `renderer.info.tide.sampleOrigin` on camera passes. Sample locations remain backend-dependent.
- `material.alphaToCoverage = true` enables hardware coverage on multisampled targets. `transparent` and `depthWrite` still control blending and depth writes. Single-sample draws keep ordinary alpha testing and blending. Shadow maps stay single-sampled. Transmission captures follow the camera's sample count.
- `Points` use CPU-expanded camera-facing quads. They support textures, perspective attenuation, fog and additive blending. The minimum projected size is one physical pixel after attenuation. The maximum and subpixel edge coverage can differ from WebGL.
- `LineSegments`, `Line` and `LineLoop` with an untextured `LineBasicMaterial` and `linewidth: 1` use native GPU line lists. Wide lines and textured lines retain independent camera-facing quads. Joins and dashes are unsupported. Sample coverage can vary by backend. Points and lines honor indexed draw ranges, RGB vertex colors and absolute or relative position morph targets. Transparent draws sort by the source bounding sphere. `renderer.info.tide.expandedSegments` counts segments on both paths. Native lines add no triangles to `renderer.info.render.triangles`.
- Set `wireframe: true` on a built-in, non-transmissive triangle material to draw the three edges of every triangle as one-pixel lines. Shared edges retain their multiplicity. Index edits need `geometry.index.needsUpdate = true`.

To overlay a HUD on the world, set `renderer.autoClear = false`. In the callback passed to `renderer.setAnimationLoop`, call `renderer.clear()`, render the world, call `renderer.clearDepth()`, then render the HUD with an orthographic camera and no background. The canvas accepts up to eight such camera layers in one callback. Overlapping layers need a depth clear or a new background. WebGL-compatible layers blend display-encoded colors. WebGPU layers blend in linear HDR before output encoding. With standard scene materials, additive HUD draws preserve the previous camera’s contribution. Normal blending attenuates it by the accumulated layer opacity.

Run `node --test packages/three/{sprites,msaa}.test.mjs` from the repository root to check projection, draw packets and texture reuse. Run `cargo test -p tide3d --test three_msaa -- --include-ignored` on a GPU host to verify sample coverage, line blending, HUD alpha and normal interpolation. The [official runner](../../tools/three/official/README.md) compares `webgl_sprites` and `webgl_points_sprites` on the original renderer, Tide3D WebGPU and macOS Metal.

### Ordinary mesh updates

Keep using `mesh.position`, `mesh.material` and the standard scene graph. The first visible owner of each compatible opaque batch validates the current geometry and material. Other meshes can reuse their membership while visibility, winding, shadow flags and material state agree. No manual dirty flag is required. Transparent ordering and custom rendering keep their own paths.

In `renderer.info.tide`, `membershipHits` counts reused assignments out of `membershipChecks` probes. On QuickJS a native tree can resolve edits to world matrices by row. The renderer sends a complete batch when its count, palette slot or tints change. `worldBytes` counts the ordinary instance stream sent to Rust and `worldPatchRows` counts edits requested there, including fallback attempts. These counters exclude other bridge calls, GPU transfers and CPU copies inside Rust.

### Resource lifetime

Call `geometry.dispose()`, `material.dispose()`, `texture.dispose()` or `instancedMesh.dispose()` when the last application owner is done. Each renderer listening to that resource retires its dependent batches. Shared surface images and shader programs stay cached until their last binding is released. Reusing a disposed resource in a later render creates fresh bindings. Removing a mesh from the scene leaves application ownership unchanged. Rendering the same scene to the same target evicts absent batches. Sealed objects without a listener table rely on that eviction or renderer disposal.

Switching scenes can retain uploaded static geometry and base maps for up to 120 submissions. The renderer hides the previous instances and revalidates resource identities and versions on return. Independent PBR surface images retain their own lifetime. Inactive batches share a limit of 128 entries and 32 MiB of estimated payload (packed geometry, base RGBA8 and source instance records). This estimate excludes JS objects, mip chains and driver overhead. See `renderer.info.tide.geometryCacheHits`, `geometryCacheEvictions`, `geometryCacheBatches` and `geometryCacheBytes` for reuse, budget/age evictions and inactive usage.

Call `renderer.dispose()` to detach this renderer's listeners and release its batches and target passes. Other Web renderers can keep using the same JS objects. A QuickJS scene owns one live GPU view. A replacement renderer can connect after the last submitted frame has been encoded. The host keeps reusable device pipelines. wgpu manages in-flight work, so disposal gives no guarantee of an immediate drop in reported VRAM.

#### Inspect a streamed scene

Call `renderer.residency()` at a checkpoint after rendering. The query visits the Rust draw table once with no GPU readback. It returns `null` before connection, after disposal or on a host without the query. Native hosts defer retirement of draws already submitted until the encoder finishes. To observe the change in the next sample, detach the group and dispose only its exclusively owned resources **before** rendering.

```ts
scene.remove(cell);
geometry.dispose();  // unique to this cell
// The shared material and texture remain owned by the world.
renderer.render(scene, camera);
console.log(renderer.residency());
```

| Field | Meaning |
| --- | --- |
| `batches`, `activeBatches` | All resident draws, and the subset with nonempty instance streams before GPU culling |
| `geometryBytes`, `instanceBytes` | Actual wgpu vertex and index buffer capacities across LODs, and source instance buffer capacities |
| `releasedBatches`, `releasedGeometryBytes` | Draw handles explicitly retired since renderer initialization or host teardown, and their geometry capacities. Replacing data under the same handle does not increment these totals |
| `baseImages`, `surfaceImages` | Registered image handles for shared base maps and auxiliary surface maps |

Compare identical views after repeated load and unload cycles. An empty instance stream can still own source buffers. These counters cover scene batches, excluding host or driver pools, pending commands, visibility scratch, offscreen passes and texture bytes. Rust callers can inspect the same draw counts and buffer sizes with `BatchRenderer::residency()`.

### Directional lights and shadows

Enable shadows and mark each casting light with `castShadow`. An active directional caster becomes the primary light even when a fill light comes first. Add the light's target to the scene if it should follow a parent transform.

```ts
renderer.shadowMap.enabled = true;
const fill = new THREE.DirectionalLight(0xb0d8ff, 0.6);
fill.position.set(-4, 3, -2);
const sun = new THREE.DirectionalLight(0xffe0b0, 3);
sun.position.set(4, 7, 2);
sun.castShadow = true;
scene.add(fill, new THREE.Group().add(sun), sun.target);
mesh.castShadow = true;
floor.receiveShadow = true;
```

Each render considers visible lights on the camera's layers. With multiple casting directional lights, the lowest object ID among active casters selects the primary light. Without an active directional caster, the first visible directional light in traversal order is primary. Moving, hiding, disabling or reordering lights takes effect on the next render.

Directional and spot shadows use one depth layer each. Point lights use six 90° faces each. For example, two casting point lights fill the 12-layer budget. Lights with zero intensity or zero shadow intensity use no layers. A view can also project one spotlight's RGBA8 `map` with or without shadows. Requests exceeding the light, layer or projected image limits throw. Each shadow map must be square with a side of 1–2048 pixels. A point light uses its nonzero `distance` as the far plane, otherwise `shadow.camera.far`.

Layers share a depth array sized to the largest active map and use individual viewports. The array costs four bytes per texel per layer, up to 192 MiB at 12 × 2048². The renderer drops the attachments when the last caster or receiver leaves. The default PCF uses five rotated samples, reselecting the cube face for each point-light sample. For directional lights, `THREE.setShadowFilter(sun, 'pcss')` enables an eight-sample blocker search and sixteen comparisons with `sun.shadow.radius` limiting the filter in texels. Select `'pcf'` to restore the default. Set each light's `shadow.bias`, `normalBias`, `radius` and `intensity` independently.

Run `node --test packages/three/directional-light.test.mjs` to verify view data and culling with the sibling three.js checkout. Run `cargo test --locked -p tide3d --test three_shadows -- --ignored` on a GPU for per-channel point-light shadows across face boundaries, a moving marker behind glass, and a small HDR sky with independent background gain.

Enable a separate list of up to 64 unshadowed point lights on the WebGPU adapter. A point that casts a shadow moves back to the regular list, subject to the eight-light and twelve-layer limits. The renderer throws if either list overflows. It evaluates all active lights per fragment. Frame time therefore depends on the number of lights and covered pixels.

```ts
import * as THREE from '@tide3d/three/webgpu';
const renderer = new THREE.WebGPURenderer();
renderer.lighting = new THREE.DynamicLighting();
```

Read `renderer.info.tide.dynamicPoints` after rendering. Changing a light's position, removing lights and adding new ones use the same shader. The [lighting notes](../../docs/lighting.md) describe the GPU test.

### Clipping, normal views and groups

```ts
const plane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
renderer.localClippingEnabled = true;
mesh.material.clippingPlanes = [plane];
mesh.material.clipShadows = true;
plane.constant = 0.2;
```

A world-space plane removes fragments at negative signed distance. `renderer.clippingPlanes` affects the main view. Local planes require `localClippingEnabled`. With `clipIntersection`, all local planes must reject the fragment to remove it. Only local planes with `clipShadows` affect the shadow pass. This path supports built-in surface materials and up to 32 plane records per view, counting local planes for each material variant. Custom shaders require explicit clipping in shader code.

`MeshNormalMaterial` visualizes smooth geometry normals in view space. Transformed vertex normals are normalized before interpolation, including under nonuniform instance scaling. Set `flatShading: true` to derive a face normal from the transformed triangle in the fragment shader. This also works with built-in Phong and Standard materials. Normal maps and bump maps are outside the debug path. `MeshBasicMaterial.envMap` can reflect or refract a shared `CubeTexture` with multiply blending. See [surface maps](PBR.md) for probe and rotation limits.

The WebGPU entry point supports `MeshToonNodeMaterial` with the built-in two-band shading and ordinary color parameters. `BundleGroup` retains group visibility and transforms. Its meshes use normal draw submission without a cached GPU command bundle.

### Animate scene properties in Rust

Use `SceneBehavior` in a Tide3D game to drive numeric properties on existing Three.js objects. The constructor runs the callback once. Rust records the dependencies between scalar expressions and evaluates them on each explicit `update`. Changed properties are readable as soon as the call returns. No renderer or draw call is required.

```ts
import { Mesh, PointLight, SceneBehavior } from '@tide3d/three';

const mesh = new Mesh();
const light = new PointLight();
const motion = new SceneBehavior(({ time, input, transform, bind }) => {
  const pulse = time.mul(5).sin();
  const size = pulse.mul(0.1).add(1);
  transform(mesh, {
    position: { x: pulse.add(input('x')) },
    rotation: { y: time.mul(0.5) },
    scale: { x: size, y: size, z: size },
  });
  bind(light, 'intensity', pulse.add(2));
});

motion.update(0, { x: 1 });
console.log(mesh.position.x, light.intensity); // 1, 2
motion.update(0, { x: 1 }); // 0 changed properties
motion.dispose();
```

- Pass absolute time and a finite number for every named input on each call. Rewinding is supported. Use `add/sub/mul/div/min/max` and `sin/cos/neg/abs/sqrt` in the synchronous callback. Bind constants or expressions built in that callback. A program can contain up to 1,000,000 scalar instructions and 1,000,000 bindings.
- `update` returns the number of published properties. The first update writes every binding. Subsequent calls propagate changes only while values differ, distinguishing signed zeros. `motion.evaluatedNodes` counts evaluated scalar nodes including changed inputs in the last successful update. `motion.backend` is `'rust'` on native and Web (Wasm). A missing Tide3D game host or unsupported version throws `TIDE_MISSING_SCENE_BEHAVIOR`.
- Use `transform(node, channels)` once per object. It owns the entire local position, rotation, quaternion and scale until disposal, even when you drive only one axis. Omitted axes keep their initial values. Rotation is in radians. Use `bind(mesh.position, 'x', time)` for a single field when another writer needs the other axes. Duplicate claims and conflicts with engine position writers throw.
- QuickJS and Web both keep ordinary automatically updated XYZ poses in Rust. Public reads through the original vectors, Euler or quaternion fetch one snapshot per object on demand. The snapshot stays valid until a retained channel changes. Disposing the behavior leaves the last pose in those same objects. Update world matrices as usual before picking.
- On QuickJS the native transform tree consumes each pose directly. Web keeps three.js parent traversal and uses one bulk local-matrix copy on the first matrix update after a graph change. All objects in that graph share the same buffer across subsequent views. Reading world positions before rendering can trigger the copy early. A full matrix row costs 128 bytes per object, including unchanged objects in the same graph. Group independent motions separately if their update rates differ.
- Manual transforms, pivots, unsupported layouts and other Euler orders use ordinary three.js property assignments. Leave manual writes and alias edits off all owned fields. Direct poses reject these writes while ordinary assignments rely on the author's discipline. Use the standard Object3D callbacks that synchronize Euler angles and the quaternion. A Rust pose updates both representations together and skips custom change callbacks. Avoid redefining, freezing or replacing transform fields during ownership.
- Inspect `motion.directPoses` for the active Rust pose count, `motion.directChanges` for the most recent update's retained channel count and `motion.poseReads` for the lifetime number of pose snapshots fetched by JS (including disposal). On Web, `renderer.info.tide.poseMatrixBytes` counts local-matrix bytes copied during that pass. This excludes explicit matrix queries before the pass and GPU uploads.
- A non-finite input or intermediate result throws before any property changes. Correct the inputs and retry. Use writable fields with nonthrowing setters. A setter exception disposes the behavior and earlier assignments may remain. Explicit disposal releases the graph and its bindings, leaves the last values in place and rejects further updates.

After building the Web SDK, run `node --test packages/three/scene-behavior.test.mjs` to verify the Rust/Wasm graph and Three.js reads without a GPU.

### Animate instances in Rust

Use `TransformBatch` when many instances share a formula. The callback records an expression once. The renderer evaluates the local transforms in Rust (Wasm on Web) and composes the mesh parent before upload. The same batch can drive several meshes with different inputs.

```ts
import { InstancedMesh, TransformBatch } from '@tide3d/three';

const dots = new InstancedMesh(geometry, material, 256);
scene.add(dots);
const orbit = new TransformBatch(({ time, attribute }) => {
  const a = time.add(attribute('phase'));
  return { position: [a.cos().mul(5), 0, a.sin().mul(5)], rotation: [0, a, 0] };
}).bind(dots, { phase: Float64Array.from({ length: dots.count }, (_, i) => i * Math.PI / 128) });

renderer.setAnimationLoop((ms) => {
  orbit.time = ms / 1000;
  renderer.render(scene, camera);
});
```

- Time is absolute and starts at zero. Drawing more views never advances it. A repeated time, parent and material slot on the same active batch require no new submission. Changing every pose still writes every GPU instance.
- Use scalar methods `add/sub/mul/div/min/max` and `sin/cos/neg/abs/sqrt`. Return local `position`, Euler `rotation` in radians (default `order: 'XYZ'`), and/or scalar or XYZ `scale`. A program supports up to 1,024 scalar instructions, including rotation and constants. Each binding snapshots one number or an array of exactly `mesh.count` finite numbers per attribute (1–1,000,000 instances).
- Compatible opaque Standard and Basic meshes bound to the same batch may share a draw. They must share geometry, material, render state and world transform. The renderer packs input rows when membership changes. It preserves each original mesh for queries and disposal. Explicit render order or transparent materials keep separate draws.
- `dots.getMatrixAt(i, matrix)` reads the **local** pose at the current `orbit.time`, even before rendering. The CPU evaluates just that row of the recorded program in JS with the same input snapshot and rounds the result to float32. No GPU readback or per-frame matrix copy is needed.
- Use `raycaster.intersectObject(dots)` as usual. After moving a parent or mesh, let the renderer update world matrices or call `dots.updateWorldMatrix(true, false)` before picking. Three.js uses the current world matrix and reports the original mesh and `instanceId`. Picking and explicit `computeBoundingBox()` or `computeBoundingSphere()` can visit every instance. Bounds expire when time or geometry changes. Picking keeps its automatic sphere private to preserve transparent draw order.
- Use a standard material without instance colors, morphs or custom shaders. The binding owns instance transforms, count and culling. `instanceMatrix.array` holds the original manual data. Calling `setMatrixAt` while bound, querying an invalid row or producing a non-finite matrix throws. CPU cube probes still reject visible bound instances. Exclude them with layers.
- `orbit.unbind(dots)` restores manual matrices, bounds and the original culling setting. Rebind to replace inputs. `dots.dispose()` also detaches the binding. `orbit.dispose()` detaches every mesh. The renderer retires the native program on replacement, ordinary instance upload, hiding or removal. See [Kinetic](../../examples/kinetic/kinetic.js) for a side-by-side formula and JS loop.

Run `node --test packages/three/transform-batch.test.mjs` for CPU queries. With the Web SDK and release `tide-js` built, run `node tools/three/reference/transform-picking.mjs` to compare matrix reads, ray hits and sampled pixels in headless WebGPU and offscreen QuickJS.

### Reuse draw lists with moving instances

For stable scenery and [Rust-bound instances](../engine/NETWORK.md), call `renderer.renderRetained(scene, camera)`. The bound `Flow` or `NetworkFlow` keeps advancing. The renderer checks scene edits before reusing a draw list, including hierarchy, transforms, camera, lights, fog, material colors and geometry attributes. As in three.js, set `attribute.needsUpdate = true` after changing array contents, including instance matrices and colors.

The automatic path checks nodes and shared resources without scanning instance data. It covers ordinary transforms, untextured Basic, Lambert and Standard meshes, solid backgrounds and unshadowed lights. Manual matrices, custom traversal, texture maps, skinning, shadow casters, environment maps, parented cameras and overlay passes use regular extraction. Check `renderer.info.tide.retainedScene` for a cache hit and `retainedChecks` for the number of nodes covered by automatic tracking. For frequently changing scenes, `render(scene, camera)` performs normal extraction and clears the snapshot.

On a hit, `renderer.info.tide.retainedTracking` reports which invalidation strategy ran.

- `events` uses the native transform owner plus temporary setters on ordinary writable fields. Changes to shared resources and their disposal invalidate each subscribed view. Deletable attribute dictionaries, child order, exposed matrices, camera values, accessors and absent fields still require comparisons. Releasing the last view restores its observed fields. Use three.js methods or ordinary assignment to edit objects. Direct `delete material.opacity` and `Object.defineProperty()` on an observed field bypass setters and can leave the previous frame on screen. For those edits or proxied objects, use `renderer.render(scene, camera)` to force extraction and clear the snapshot. The public `geometry.deleteAttribute()` method is tracked.
- `scan` compares public values on Web and when the native owner is unavailable. To measure this control on native, set `globalThis.__tideRetainedScan = true` before drawing. Clear it to restore automatic selection.
- `manual` uses the explicit revision overload below.

On current native hosts, a hit reuses the Rust view and palette as long as the host revision matches. A stale revision causes a complete view and palette upload. The renderer still compares camera matrices, advances bound streams, and reports any stream payloads in `transferBytes`. This counts array payloads sent to the host, which can differ from GPU uploads. Set `globalThis.__tideRetainedV30 = true` before drawing to compare the previous event path with per-frame view submission. This diagnostic leaves `retainedTracking` unchanged.

For an application that already tracks changes, `renderer.renderRetained(scene, camera, revision)` skips these automatic dependency checks. Change the integer or string revision after **any** edit to the scene, including transforms, visibility, material, texture, light or geometry changes. Camera matrices, viewport, binding identity and submitted counts are still checked. Without a new revision, edits can remain invisible.

### Exposure and warmup

- Set `renderer.toneMapping = THREE.ACESFilmicToneMapping` and `renderer.toneMappingExposure = 1.05` for a filmic transform. Other curves include `THREE.LinearToneMapping`, `THREE.ReinhardToneMapping` and `THREE.NeutralToneMapping`. Node surfaces blend fog in linear light before tone mapping. For direct rendering, `material.toneMapped = false` skips this step. Offscreen camera targets keep linear light for later processing. With [Bloom or ColorGrade](../engine/RENDERING.md), ACES applies to the composite on output. A per-material opt-out cannot bypass this final full-screen operation. Defaults are `NoToneMapping` and exposure 1. PCF and PCFSoft select the same five-sample shadow filter.
- `await renderer.compileAsync(scene, camera)` waits for device initialization, warms visible geometry and textures, and builds color and shadow raster pipelines in the renderer’s normal cache without drawing or presenting a frame. `renderer.compile(scene, camera)` returns the visible material set and only warms resources once the device is ready. `forceContextLoss()` permanently disposes the renderer.
- Use `await renderer.compileAsync(scene, camera, { includeInvisible: true })` during loading to include hidden meshes and sprites and objects outside the frustum. Camera layers, hidden materials and the current visible lights still apply. The option leaves visibility untouched but can increase startup cost and cache pressure. Prepare the actual camera, lights and materials first.
- Check `renderer.info.prewarm` for `rasterPipelineCreations` (new pipelines) and `rasterPipelineCount` (resident pipelines), or `null` if unavailable. Compare against the corresponding Web frame counters in `renderer.info.tide` or the native agent profile after encoding. Rust hosts can call `BatchRenderer::prewarm_three(format, view, palette)` with the same camera and material packets used for drawing. These counts measure cache activity, not driver compilation times. Different formats, instance paths, later state changes and cache eviction can trigger new pipelines. Custom shader layers, offscreen multipass rendering and transmission captures still specialize on first use.
- A six-face `CubeTexture` (RGBA8 or linear RGBA16F) can light the scene and its background. The renderer uploads square faces directly up to 1024 × 1024 for RGBA8 or 512 × 512 for linear RGBA16F. Larger inputs and HDR backdrops shared with glass use a panorama up to 1024 × 512. Basic mirrors select ordinary source mips from the pixel footprint. PBR uses a separate GPU-filtered GGX cube with cosine-weighted irradiance at its last level. Set `needsUpdate` after editing pixels. `PMREMGenerator.fromCubemap` and `fromEquirectangular` supply textures for this pipeline. `fromScene(scene, sigma)` captures six 256 × 256 HDR faces with a depth-tested diffuse and emissive approximation, reports `PROBE_ROOM` and applies a spherical Gaussian of angular width `sigma` before GGX filtering. See [environment lighting](PBR.md) for limits and readback tests.
- `MeshPhysicalMaterial` supports thin-film iridescence, fabric sheen, anisotropic GGX highlights and a separate clearcoat lobe with independent `clearcoatNormalMap` and `clearcoatNormalScale`. Roughness, metalness and eleven [physical factor maps](PBR.md) share four UV samples. Matching packed channels reuse a single lookup, including linear alpha from sRGB color textures. Material anisotropy uses authored tangents on static smooth meshes with a free vertex color lane, or UV derivatives in the absence of tangents. Each RGBA8 UV0 surface map and base texture can generate mipmaps with any of the four mip filters. Magnification uses its own nearest or linear filter. Trilinear minification plus linear magnification supports texture anisotropy up to 16. Other combinations use isotropic sampling.
- For glass, use `new THREE.MeshPhysicalMaterial({ transmission: 1, thickness: 0.2, ior: 1.5, roughness: 0 })`. The [screen-space transmission pass](TRANSMISSION.md) captures opaque standard draws in linear HDR with the camera's 1× or 4× sampling. Set `renderer.transmissionResolutionScale = 0.5` to halve each capture dimension. Positive `dispersion` traces one ray per RGB channel. `DoubleSide` adds a back-face capture. Compare `renderer.info.tide.transmissionBatches` with `transmissionLayers` to check whether distant glass shares an input. Up to eight layers receive distinct inputs. Instances within a batch, ordinary transparent draws and custom shaders do not contribute additional refraction stages. Strict mode rejects multiple lighting probes in a view.

Run `node --test tools/three/reference/hill.test.mjs` from the repository root for the SDK regression tests.

### Depth-aware blur and instance animation

```ts
import { pass, gaussianBlur, RenderPipeline } from '@tide3d/three/webgpu';

const source = pass(scene, camera);
const blur = gaussianBlur(source.getTextureNode());
blur.directionNode = source.getLinearDepthNode().remapClamp(0.15, 0.30);
const pipeline = new RenderPipeline(renderer, blur);
renderer.setAnimationLoop(() => pipeline.render());
// Call pipeline.dispose() after stopping the animation loop.
```

The scene writes linear color and view distance into an RGBA16F target using the renderer’s sample count. The renderer applies a separable Gaussian blur and encodes sRGB on presentation. The two remap limits are fractions of the camera depth range. MSAA resolves distance and color together, so silhouettes can differ from a separate sampled depth texture. The depth path requires opaque depth-writing materials with alpha-to-coverage disabled, `NoToneMapping` and a finite far plane up to 65504. A constant scalar or `Vector2` direction also works. Supported sigma values are integers from 1 to 12.

An instanced `MeshStandardNodeMaterial` can combine `range`, `mix`, `oscSine` and `time` in `colorNode` and `metalnessNode`. The host evaluates scalar and RGB expressions per instance. One matrix stream and one shared bone pose feed all instances. Color uses the standard packed instance tint. Distinct metalness values consume the same 255 material rows as other meshes. Unsupported combinations with other node slots throw.

### Screen-space reflections

```ts
import { RenderPipeline, pass, ssr } from '@tide3d/three/webgpu';

const mirror = ssr(pass(scene, camera));
mirror.maxDistance.value = 3; // view-space units, measured along the surface normal
mirror.thickness.value = 0.03;
mirror.quality.value = 0.5;
mirror.binaryRefine = true;
mirror.temporal = true; // Optional. Call pipeline.resetHistory() after a camera cut.
const pipeline = new RenderPipeline(renderer, mirror);
renderer.setAnimationLoop(() => pipeline.render());
// Stop the animation loop and call pipeline.dispose() on teardown.
```

This path targets opaque metallic surfaces on a centered perspective camera with `0 < near < far < 65504`. Supply environmental lighting for screen misses. Use `NoToneMapping` or `ACESFilmicToneMapping`. The renderer captures packed view normals and metalness/roughness, specular reflectance and view distance, and linear scene color. It traces up to 256 steps with optional five-step refinement. The four full-size single-sample RGBA16F images cost 32 bytes per pixel before depth attachments. When blur is enabled, four additional targets sample premultiplied radiance and coverage at half through one-sixteenth resolution, adding about 1 MiB at 768 × 512. Squared roughness selects between adjacent levels. The `smaa` approximation applies directional edge filtering to the linear composite before tone mapping and needs one more full-size target (3 MiB at that resolution). Changing `intensity.value` (0–1) changes the contribution. `blurQuality` (1, 2 or 3) adjusts the spatial sample count. Shader-only surfaces and transparent layers cannot supply the opaque depth buffers.

For further processing, call `const { depth, normalMaterial } = pipeline.renderSSRToTarget(target, scene, camera)` in place of `pipeline.render()`. Use a regular linear RGBA16F `WebGLRenderTarget` and the same scene and camera as the SSR graph. The composite, including optional edge filtering, uses the target dimensions. The pipeline restores the previous render target and leaves tone mapping and sRGB encoding to the final display pass. Debug views and unrelated graphs are rejected.

Both returned textures come from the existing single-sample opaque passes. Sample `depth.a` for positive view distance (65504 for background) and `depth.rgb` for specular reflectance. Sample `normalMaterial.rg` for the octahedral view normal, `.b` for metalness and `.a` for roughness. Ignore the normal and material channels on background pixels. Rebind these textures on every draw because history swaps the depth texture. Use them only until the next pipeline draw or disposal. The pipeline owns both textures and the caller owns `target`. If a subsequent pass fails, call `pipeline.resetHistory()` before retrying.

With `temporal` enabled, each pipeline retains one previous frame of linear scene color and reflectance with view distance. This adds two RGBA16F images (16 bytes per pixel, 6 MiB at 768 × 512), excluding depth attachments. The GPU projects each hit into the previous camera and checks depth and color before blending up to half of the previous scene sample. Each draw still traces the current frame. The history contains no resolved reflections.

`pipeline.info.reflection` reports `'current-frame'` on the first draw and when temporal sampling is off, `'camera-reprojection'` for camera-only history, `'object-reprojection'` when an extra motion pass handles changed surfaces, and `null` when reflections are disabled. Individual samples can still be rejected. Switching the pass, scene, camera or renderer, resizing, disabling reflections or failing a draw invalidates history. Use `pipeline.resetHistory()` for a cut that reuses the same camera. Call `pipeline.dispose()` when finished.

The supported r188 mirror graph with `reprojectedBeauty` selects temporal sampling automatically. Octahedral normals and paired metalness/roughness use separate passes. For rigid meshes, the depth pass records the visible mesh's previous world transform by object identity. Moving a parent also counts. At a reflected hit, the shader checks current depth and maps the local surface point to the previous view. A new mesh or a revised position/index buffer rejects old samples. Mark changed attributes with `needsUpdate`.

`pipeline.info.motionDraws` counts motion draws, including invalidation masks. Static objects need no additional draw. The first changed view allocates one extra RGBA16F target (3 MiB at 768 × 512 before depth storage), reused until temporal sampling stops or the pipeline releases the effect. The pass uses the mesh's triangle coverage with a depth check. Coplanar surfaces, clipped or cutout edges and shader deformation may still be ambiguous. Skinned meshes use the previous and current bone palettes in the motion vertex shader. The compute skin path supports up to 128 bones per mesh with non-interleaved position, skin index and weight data. For morphs and CPU-resolved poses, the pipeline snapshots the resolved positions on change (up to two 12-byte copies per vertex). It never changes the application's geometry. Changing the index range or rebinding a skeleton invalidates correspondence. Unused draw buffers retire after four quiet frames or a history cut. Instancing, expanded geometry and unsupported skin layouts in the opaque prepass set `pipeline.info.motionFallback` and use current-frame reflections for the view. For a sampled velocity texture, use a null `tVelocity` uniform in a [composer ShaderPass](../engine/RENDERING.md) with the SSR pipeline on `RenderPass.pipeline`. There is no stochastic denoising or offscreen geometry. The `smaa` wrapper on the reflection graph uses a spatial edge approximation (`pipeline.info.antialias === 'spatial-edge'`). Direct output of arbitrary MRT attachments and unrelated postprocessing graphs remains unsupported. See [BokehPass](../engine/RENDERING.md) for thin-lens depth of field.

### Dynamic reflection probe

For an approximate local mirror, give `MeshBasicMaterial.envMap` the texture of a `WebGLCubeRenderTarget`. Attach a `CubeCamera` to the scene, hide the mirror, call `camera.update(renderer, scene)` and restore visibility. The camera samples opaque meshes with current transforms, including skinned poses. The CPU capture supports linear RGBA8 up to 64 × 64 per face or `{ type: HalfFloatType }` up to 256 × 256 per face. It approximates ambient, directional and point lighting with flat normals, perspective-correct base textures, emissive color and exponential fog. It omits transparent helpers, shadows and custom shaders. The usual scene probe samples these faces. A mirror alone leaves standard materials' indirect lighting unchanged. The scene supports one distinct reflection source. Changed faces require a fresh probe bake, so prefer static probes where possible. Check `renderer.info.tide.environmentApproximations` and `environmentBakes`. Direct rendering into an individual cube face remains unsupported.

### Canvas, viewport and counters

- `setDrawingBufferSize(width, height, ratio)` updates logical size and pixel ratio together without changing CSS. `getViewport(new THREE.Vector4())` reads logical coordinates. `getCurrentViewport` reads physical pixels from the browser canvas or the native host window. Native windows own their actual render resolution.
- On WebGPU and in the QuickJS host, `setRenderTarget(target)` selects a full 2D RGBA8 or RGBA16F attachment. Set `samples: 4` on a `WebGLRenderTarget` for 4× MSAA. Both camera and shader passes use a single sample when `samples` is 0 or 1. The color attachment resolves to a regular texture on the GPU. Read its texture in a later pass and restore the canvas with `setRenderTarget(null)`. `getRenderTarget()` returns the current object. `setSize` and `dispose` invalidate its GPU allocation. Partial viewports, direct writes to individual cube faces or mip levels, and clear alpha other than 1 are unsupported.
- For shader-only MRT, set `count` to 2–4 and write each `gl_FragData[i]` in one ShaderMaterial. Use matching 2D RGBA attachments. Read `target.textures[i]` in a later pass. Enable `generateMipmaps` and `LinearMipmapLinearFilter` on a color texture before rendering to sample it with `textureLod`. Lit PBR surface data still uses separate camera passes.
- A single-sample, single-color camera target can take `depthTexture: new THREE.DepthTexture(w, h)`. An extra opaque draw stores device depth in FP16 red (near 0, far and background 1). Use a regular sampler without comparison. The internal Depth32Float attachment remains private. See [GPU examples](../../tools/three/reference/cinematic.js).
- On WebGPU and QuickJS (desktop and mobile), a second camera can render a lit scene to an attachment using the regular material pipeline. Use `renderer.setRenderTarget(target)`, `renderer.clear()`, `renderer.render(scene, camera)` and restore the previous target before sampling it with a basic material or a supported shader. Wait for `renderer.ready` on Web. Clear requires opaque color and depth together. Use an explicit ShaderMaterial to read a previous target alongside a standard mesh. Reading the active attachment, arbitrary `onBeforeCompile` edits, and independent depth/stencil clears remain unsupported. `info.tide.cameraTarget` is zero for the main scene and a handle for a lit offscreen pass.
- Shader-driven points and line segments can be skipped on the scene path with `renderer.unsupportedPrimitives = 'skip'`. This is opt-in. Check `info.tide.skippedShaderPrimitives` after each render. It counts omitted objects. The default keeps strict errors.
- For multiple screen passes reading a render target, set `renderer.autoClear = false`. After restoring the canvas, call `renderer.clear()` once and draw the layers in order. This supports up to 64 consecutive basic or shader layers within one animation callback. Keep referenced resources stable until the final draw. Independent lit scenes and accumulation across frames are outside this path. A standalone shader can use `#include <colorspace_fragment>` to encode linear color for display.
- Triangle ShaderMaterials on the main canvas, in lit camera passes, and in shader-only targets use the same Naga translation. Mixed scenes share the camera’s color and depth attachments with the standard pipeline. Opaque custom meshes follow standard opaque batches, blended custom meshes follow standard transparent batches. This does not provide global transparent sorting, custom shadow casting or order equivalence for coplanar surfaces. Standalone compositing passes report `ShaderPass`. Check `info.tide.passDraws` on a mixed view.
- Supported inputs include scalar floats, vectors, constant-length arrays, mat4 and mat4 arrays, camera transforms, `InstancedBufferAttribute`, instance matrices, instance colors and sampler2D. Single-level inputs use the base image. For an automatically generated RGBA8 mip chain (`generateMipmaps = true` plus a mip filter) or a [complete manual RGBA8 DataTexture pyramid](PBR.md#手动多级纹理), fragment texture2D or texture selects the level from screen-space derivatives. Both stages accept explicit textureLod on these pyramids. The translator handles `USE_INSTANCING`, `USE_INSTANCING_COLOR`, `gl_InstanceID`, `gl_VertexID` and bottom-left `gl_FragCoord`. Keep custom bounds conservative for vertex displacement or set `frustumCulled = false`. Sampler filtering, color conversion and some GLSL semantics can differ. QuickJS can issue multiple offscreen passes followed by one window submission per frame.
- Use `node tools/three/reference/material-check.mjs` after building the SDK and native runner. The [Helios Drift example](../../examples/helios-drift/README.md) combines instanced tower shaders, a procedural sky, standard materials and HDR postprocessing.
- To collect CPU timings for each render pass, set `renderer.info.measureTimings = true` before rendering. `matrixMs`, `batchMs`, `syncMs` and `submitMs` in `renderer.info.tide` otherwise default to `null`. Phase traces and native pass profiling enable timing automatically. Draw and upload counters remain available without timing.
- Set `renderer.info.autoReset = false` to accumulate draw and triangle counters. `renderer.info.reset()` clears these counters and preserves the frame number and latest `info.tide` sample. Native draw counters reflect the previous GPU submission.
- Native rendering keeps the original Object3D and Matrix4 references. Use `renderer.info.tide.matrixNativeScan` to check for native matrix synchronization. `matrixNodes` counts native slots, `matrixScanned` counts slots read or restored this pass, `matrixRetained` counts slots skipped, `matrixUpdates` counts recomputed transforms, `matrixWrites` counts individual matrix elements written back, and `matrixSkins` counts accelerated SkinnedMesh objects. Custom update methods can trigger a full JS traversal.
- `matrixEdits` counts local transform changes. `matrixVisited` reports propagation or topology rebuild work, while `matrixChecks` counts individual matrix scalars compared. After the initial scan, the native SDK tracks local edits. A topology change can require another full scan. Accessing `matrix.elements` switches that matrix to scalar comparisons so direct array writes remain visible. Freezing the matrix or deleting or redefining the property before first access is unsupported in the instrumented native bundle.
- For standard native scene trees, Rust selects render candidates in traversal order. Keep using `add`, `remove`, `visible`, and `renderer.render(scene, camera)`. Camera layers and mutable material values are evaluated on each pass. Small trees, manual branches and custom visible traversal keep the JS path. Avoid mutating the children array or changing object type tags directly.
- `renderer.info.tide.extractionPasses` includes `extractionReuses` where the same list was reused. `nativeBones` counts bones evaluated in Rust and `nativePoseBytes` records palette uploads made inside the host. `materialEdits` and `materialBytes` report changed slots and submitted array bytes for ordinary scene materials.
- For static terrain samples, `new THREE.PointIndex2D(new Float64Array([0, 2, 1, 4]))` snapshots coordinate pairs. Use `nearest(x, z)`, `within(x, z, radius)` or `nearestBatch(pairs)` to get original point indices. The native host uses a Rust spatial index. The browser uses linear queries. See the [terrain example](https://github.com/wgqqqqq/tide3d/blob/main/docs/native-point-index.zh-CN.md).
- On the native host, `renderWorldTests`, `renderWorldEdits`, `renderWorldTransforms` and `renderWorldFallbacks` count resolved candidates, rows sent, world bounds rebuilt and unresolved candidates per pass. Camera motion still tests bounds. Call `renderer.render(scene, camera)` normally. Moving an object never requires manually marking a render world dirty.
- `worldBatches` counts ordinary instance batches submitted to Rust and `worldSkipped` counts unchanged batches reused. `passEdits` counts changed offscreen draw records out of `passDraws`. `nativePoints` counts points processed in Rust. All are per pass.
- `nativeCullTests` and `nativeCulled` report batched CPU frustum tests and rejects for ordinary meshes. `nativeCullBytes` counts input and output views. `canvasUploadBytes` is the part of texture traffic read directly from native canvases. `imageUploadBytes` tracks direct WebP uploads from the native image loader. These per-pass counters are separate from GPU visibility dispatches.
- The native bundle can generate standard Box, Plane, Sphere, Cylinder and Cone geometry in Rust. Keep the usual constructors. `geometryStats()` reports cumulative `generated`, `generatedVertices` and `generationMilliseconds` for accelerated calls.
- Use `THREE.heightfieldGeometry(64, 64, {segments: 128, seed: 17, origin: [-32, -32]})` for a procedural tile or supply `heights` as a Float32Array. The result is a BufferGeometry. The browser uses a JS fallback. Native counters include `heightfields`, `transforms` and `transformedVertices`. Use `road: { points, width, shoulder }` to fit a tile to an XYZ polyline stored in a Float32Array. See [terrain](../../docs/native-world.zh-CN.md), [roads](../../docs/native-roads.zh-CN.md) and [Render World](../../docs/render-world-2.zh-CN.md).

Run `node tools/three/renderer-test.mjs` and `node --test tools/three/reference/targets.test.mjs` with the sibling three.js checkout to verify these APIs.

For the native two-pass check on a desktop with a GPU, run the following from the repository root after preparing the [native JavaScript tools](../../tools/three/native). It samples a resized RGBA16F texture on a fullscreen quad, checks red and green center pixels from different frames, and disposes the target after submission. A second check verifies 4× HDR edge coverage before and after resizing, canvas depth with `colorWrite: false` and additive blending.

```sh
cargo build --release --locked -p tide3d-js --bin tide-js
node --test tools/three/reference/targets-native.test.mjs
```

## Build and verify in the Tide3D repository

Use stable Rust with the `wasm32-unknown-unknown` target, `wasm-bindgen-cli 0.2.130`, Node.js 22, npm, Playwright and a WebGPU-capable Chrome. Put the Three.js checkout at `../three.js` or set `THREE_DIR`. The fixture revision is `9f75186752b0f456519e854f49f326e368bfa956`. The build uses the checkout's `build/three.core.js` and the fixture step verifies it against the pinned commit.

```sh
node tools/three/build.mjs
node tools/three/prepare.mjs
node tools/three/smoke.mjs
node tools/three/report.mjs
node tools/three/serve.mjs
```

Open http://127.0.0.1:8049/ to inspect captures or launch each example. The comparison harness fixes the random seed and animation steps, checks the unchanged module bodies, inspects the rendering contexts and compares full-frame screenshots. It also exercises a separate 10,000-instance scene. These checks measure compatibility and submitted work. They do not measure frame time.

The staged Vite starter is a separate consumer of the packed tarball. Run `npm install` in `target/three-examples/starter`, then `npm run build` for a strict type check and production build or `npm run dev` for a live preview.

### Scene roots and vertex colors

Pass a scene, group or mesh to `render(root, camera)`. The active camera is required even for a single mesh. The renderer uses the canvas clear color and no scene lighting for a bare unlit mesh.

Use `vertexColors: true` on meshes with RGB attributes. Mark the attribute with `needsUpdate` after edits. Normalized integer tints use [0,1], float32 tints use [0,4]. Values are clamped at both ends. Untextured meshes use two UV lanes for RGB16. Mapped meshes store RGB8 in one normal lane, reconstructing the normal from XY and a hemisphere sign. A shared image revision uploads once while a batch owns it.

| Feature | Behavior |
| --- | --- |
| Alpha | Alpha cutout, including the shadow pass. An independent `alphaMap` scales opacity by its green channel. Conventional and additive blending. Transparent objects sort by group and object order, projected sphere center and object ID. Each instanced draw keeps one key. Opacity and threshold use 8 bits. |
| Occlusion | Standard and Physical sample the red channel of a linear RGBA8 UV0 or UV1 `aoMap` per fragment. UV1 requires a two-component `uv1` attribute and an unused vertex-color lane. Tile offsets up to ±1024 and 12-bit fractional UVs preserve interpolation across repeat seams. `aoMapIntensity` affects indirect lighting. Manual AO mip chains are unsupported. The old vertex approximation requires explicit `legacy` mode. |
| Emission | Standard, Physical, Lambert and Phong accept an independent RGBA8 UV0 `emissiveMap` or share the base sample. For generated mipmaps set `generateMipmaps = true` and choose a mip filter. Manual emission mip chains are unsupported. Use `SRGBColorSpace` for sRGB input. [Nightport](../../examples/nightport/README.md) uses a separate linear window mask. |
| ShaderMaterial | The default `renderer.shaderPolicy = 'strict'` compiles supported GLSL to native vertex and fragment stages. A visible unsupported `onBeforeCompile` hook throws instead of running the unmodified program. `RawShaderMaterial` supports GLSL ES 1.00 triangle shaders with an explicit `attribute vec3 position`, matrix uniforms, custom attributes (including normalized RGBA), varyings and uniforms. GLSL3, skinning or morphs on custom materials, and arbitrary WebGL chunks are unsupported. |
| Legacy adapter | Set `renderer.shaderPolicy = 'legacy'` before the first render only when accepting approximations. The old scene evaluator bakes into vertex colors or uses compute for eligible inputs. It omits compile hooks. Inspect `info.tide.shaderPolicy`, `customHooks`, `gpuShaderUpdates` and `bakedShaders`. Direct offscreen shader passes still use GLSL. |
| Depth | `ShaderMaterial` accepts all eight three.js depth comparisons on canvas and render targets. Standard draws use `LessEqualDepth`. Strict mode rejects a different effective comparison on a standard draw. `FrontSide` and `BackSide` cull the opposite faces on standard meshes, reversing winding for mirrored mesh transforms. `DoubleSide` stays two-sided. Shadow passes cull the opposite side from the camera pass on single-sided geometry. An explicit `shadowSide` override is unsupported. Individual negative-scale instances are unsupported. Negative depth bias is approximate. |
| Metrics | `info.tide` includes culled objects, avoided vertex packing, texture bytes and reuses, baked shader objects, fragment and vertex AO, skipped legacy hooks and independent emission. Inspect `renderer.info.warnings` for `CLEARCOAT_UNORM8`, `PHYSICAL_NORMAL_FILTER` and `TRANSMISSION_SCREEN_SPACE`. Each warning is emitted once per affected material. `physicalApproximations` counts affected objects per frame. |

Run `node tools/three/renderer-test.mjs` and `node tools/three/shaders-test.mjs` to verify these paths.

### Runtime diagnostics

The object returned by `getContext()` only exposes renderbuffer sample queries for RGBA8, SRGB8_ALPHA8, RGBA16F and DEPTH_COMPONENT24. Color formats return `Int32Array([4])`. DEPTH_COMPONENT24 returns an empty list. The internal Depth32Float attachment cannot be resolved to a sampled depth texture. There is no underlying WebGL context. Surface MSAA is independent.

The default path rejects unsupported drawing features. Set `renderer.diagnostics = true` explicitly for an opaque geometry inspection pass. This ignores all maps and shader hooks, limits vertex colors to [0, 1], and uses basic or Lambert shading. Shader materials, alpha-tested objects, transparent draws and some other types are omitted. Inspect `renderer.info.tide.diagnostics` for the number of simplified or skipped objects. Keep diagnostic performance results separate from full rendering.

### Fog

`scene.fog = new THREE.FogExp2(0x9bc6de, 0.025)` accepts a finite, nonnegative density. The falloff uses camera-space depth on both perspective and orthographic cameras. Updating `density` changes the next frame. Set it to zero or assign `scene.fog = null` to remove the effect. Set `material.fog = false` to exclude a mesh from the world fog, for example a sky dome. A camera target uses world lighting and fog when a visible lit mesh is present. The basic-only and ShaderMaterial-only target paths leave fog to the shader.

Run `node tools/three/fog-test.mjs` with the sibling three.js checkout to verify the shared JS view layout.
