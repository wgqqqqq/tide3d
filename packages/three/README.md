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

For strict TypeScript use `"paths": { "three": ["./node_modules/@tide3d/three/index.d.ts"] }` under `compilerOptions` in the app's `tsconfig.json`. This exposes the supported renderer methods and `renderer.info.tide`. Use bundler module resolution. Avoid mixing multiple core copies in the same graph.

## Runtime behavior

- `setAnimationLoop` waits for Wasm and WebGPU. A direct `render` before initialization queues the latest view. Await `renderer.ready` to catch startup errors or to submit a single frame explicitly. Call `dispose()` when done.
- Supports perspective and orthographic cameras, nested groups, visible layers, indexed and non-indexed triangle `BufferGeometry`, `Mesh` and `InstancedMesh`. After editing a buffer, set `attribute.needsUpdate = true`. This also applies to `instanceMatrix` and `instanceColor`. Camera changes leave resident instances intact.
- Compatible opaque meshes sharing geometry, map and shading factors batch automatically. Color stays per instance. Use `renderer.info.render.calls` for draws and `renderer.info.tide` for the path, submitted instances, geometry uploads, GPU instance-buffer bytes and visibility dispatches. The byte counter excludes WebAssembly copies, textures and uniforms. Counts are per submitted frame before visibility filtering.
- Solid backgrounds, linear `Fog`, exponential squared `FogExp2`, ordinary 2D base-color maps, basic, Lambert, toon and standard materials. Phong is approximated with a roughness conversion. Ambient, one directional light, inverse-square point lights and one upward hemisphere light can be combined. Enable directional shadows with `renderer.shadowMap.enabled`, `sun.castShadow`, `mesh.castShadow` and `floor.receiveShadow`. Filtering uses a fixed 3×3 kernel. Maximum 255 concurrent material variants. Color, shading, texture filtering and edge coverage can differ.
- Use r188's GLTFLoader and AnimationMixer for self-contained, supported GLBs. Skinning and position/normal morph targets run on the CPU. Animated meshes can re-upload their attributes and color maps. Physically based lighting is approximate.
- The browser adapter requires WebGPU. Opaque canvas, fixed 4× MSAA, sRGB output and no tone mapping. No raw GL API, general GLSL pipeline, material arrays, lines, points, normal or metallic-roughness maps, environment maps, render targets or postprocessing in this adapter yet. Some unsupported combinations throw and some material properties have no effect. Test against your scene before migrating.

### Canvas, viewport and counters

- `setDrawingBufferSize(width, height, ratio)` updates logical size and pixel ratio together without changing CSS. `getViewport(new THREE.Vector4())` reads logical coordinates. `getCurrentViewport` reads physical pixels from the browser canvas or the native host window. Native windows own their actual render resolution.
- Only the full canvas and the default target are supported. You can save and restore the full viewport and `null` target. Partial viewports, offscreen targets and clear alpha other than 1 throw. No WebGL context attributes are simulated.
- Set `renderer.info.autoReset = false` to accumulate draw and triangle counters. `renderer.info.reset()` clears these counters and preserves the frame number and latest `info.tide` sample. Native draw counters reflect the previous GPU submission.

Run `node tools/three/renderer-test.mjs` with the sibling three.js checkout to verify these APIs.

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
| Alpha | Alpha cutout, including the shadow pass. Conventional and additive blending. Sort transparent batches by the first instance, without per-instance sorting. Opacity and threshold use 8 bits. |
| Occlusion and emission | AO uses the selected UV channel, sampled per vertex and folded into the tint. Emission supports the same texture as the base map. A separate emissive map is ignored. |
| ShaderMaterial | A restricted GLSL evaluator bakes opaque fragment math and sampler2D values into vertex colors. Uniform-only updates are rate limited. Includes pass-through projection and far depth. Unsupported statements and layouts throw. This does not compile general GLSL or apply `onBeforeCompile` edits. |
| Depth | Supports depth test/write flags and a coarse negative depth bias. Geometry is two-sided. |
| Metrics | `info.tide` includes culled objects, avoided vertex packing, texture bytes and reuses, baked shader objects, AO objects and counts of objects with unexecuted custom hooks or separate active emissive maps. |

Run `node tools/three/renderer-test.mjs` and `node tools/three/shaders-test.mjs` to verify these paths.

### Runtime diagnostics

The object returned by `getContext()` only exposes renderbuffer sample queries for RGBA8, SRGB8_ALPHA8 and DEPTH_COMPONENT24. The empty set indicates that user-created multisampled offscreen targets are unavailable. There is no underlying WebGL context. Surface MSAA is independent.

The default path rejects unsupported drawing features. Set `renderer.diagnostics = true` explicitly for an opaque geometry inspection pass. This ignores all maps and shader hooks, limits vertex colors to [0, 1], and uses basic or Lambert shading. Shader materials, alpha-tested objects, transparent draws and some other types are omitted. Inspect `renderer.info.tide.diagnostics` for the number of simplified or skipped objects. Keep diagnostic performance results separate from full rendering.

### Fog

`scene.fog = new THREE.FogExp2(0x9bc6de, 0.025)` accepts a finite, nonnegative density. The falloff uses camera-space depth on both perspective and orthographic cameras. Updating `density` changes the next frame. Set it to zero or assign `scene.fog = null` to remove the effect. Fog applies to all scene meshes. Per-material opt-out is not yet supported.

Run `node tools/three/fog-test.mjs` with the sibling three.js checkout to verify the shared JS view layout.
