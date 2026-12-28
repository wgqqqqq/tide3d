# Live desktop preview

`tide-view` runs a trusted JavaScript bundle in QuickJS on a native window. On macOS the renderer uses Metal. The terminal shows the selected GPU and the name of each bundle as it opens.

## Open a prebuilt scene

From the repository root, with the prepared bundles in `target/three-native`, run

```sh
cargo run --locked --release -p tide3d-js --bin tide-view
```

To start at a particular scene, pass the bundle directory and the name from its `manifest.json`. You can also open a single packaged script.

```sh
target/release/tide-view target/three-native gltf
target/release/tide-view target/three-native/interactive_cubes.js
```

| Input | Action |
| --- | --- |
| Left / right arrows | Switch scenes in manifest order, wrapping at either end |
| Mouse movement | Send `mousemove` to the scene's document, including raycasting examples |
| Resize window | Update the native render target and dispatch a JavaScript `resize` event |
| R | Reload the current bundle from disk and restart its clock |
| Esc | Exit |

Switching scenes creates a fresh JS runtime. Window sizes and mouse coordinates use physical pixels. For a perspective camera, a conventional three.js resize listener keeps the projection in sync.

```js
window.addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
```

## Build your own JS or TS entry

Use Node 22 and an r188 three.js Git checkout at `../three.js`, or set `THREE_DIR` to its path. The [bundler](../../tools/three/native/bundle.mjs) resolves `three`, add-ons and local GLB imports. It expects the pinned upstream revision in the checkout. The following commands keep esbuild and your output in `target/`.

```sh
npm install --prefix target/view-tools esbuild
export ESBUILD="$PWD/target/view-tools/node_modules/esbuild/lib/main.js"
TIDE_JS_OUT=target/my-scenes node tools/three/native/bundle.mjs tools/three/starter/main.ts
cargo run --locked --release -p tide3d-js --bin tide-view -- target/my-scenes main
```

Replace `tools/three/starter/main.ts` with your entry file, or list several entry files with distinct names. After editing a source file, rerun the bundle command and press R. To generate the standard set of examples, run `node tools/three/native/bundle.mjs` with no entries.

The viewer accepts bundles produced by this pipeline. Raw ES modules and TypeScript source must be bundled first. Use trusted code only. The native host supplies a frame clock, a canvas handle, basic window and document events, and a GPU binding. Browser layout, general-purpose networking and DOM controls are outside this host.

## Smoke test

```sh
TIDE_FRAME_LIMIT=8 target/release/tide-view target/three-native gltf
```

The viewer exits after presenting eight frames and prints the last frame's path, physical size, draws and instance count. For fixed-size offscreen measurements and captures, use `tide-js`.
