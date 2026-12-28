# Animated triangle meshes

[Reef](../examples/common/reef.rs) loads a local glTF 2.0 binary, samples the skeleton and renders into a host-owned texture. Run it in a desktop window with `cargo run --locked --example island -- --reef`. Drag to orbit, scroll to zoom, press Space to pause and R to reset. The browser example at `/reef.html` also supports seeking, two-finger zoom, and 0.5×, 1× or 2× playback.

## From a GLB to a frame

Desktop and WebGPU Reef select [compute skinning](skinning.md) on capable devices. For live changes, use [asset handles and reload](resources.md). The following example shows the CPU path used by the baseline checks and NSH.

Use the `tide3d-gltf` crate alongside `tide3d`. The asset crate depends on `tide3d-core` and requires no GPU. The application owns the model, clock, camera, device and frame encoder. The following calls fit in a function returning `Result<(), String>`.

```rust
let mut model = tide3d_gltf::Model::from_glb(bytes)?;
let mut renderer = tide3d::mesh::MeshRenderer::new(device);
renderer.upload(device, queue, model.meshes())?;

// Repeat for each frame. This example deliberately loops the first clip.
let duration = model.duration();
let pose = if duration > 0.0 { seconds % duration } else { 0.0 };
model.sample(pose)?;
renderer.update(queue, model.meshes())?;
renderer.draw(frame, &camera);
```

- The default scene, or the first scene if unspecified, is traversed in a parent-first order for transforms. Each instantiated triangle primitive becomes an owned mesh. Rigid meshes retain a world matrix. Skinned vertices are already in world space and use the identity matrix.
- All animations support LINEAR and STEP translation, quaternion rotation and scale channels. `model.sample(t)` clamps to the first clip. Use `model.clips()`, `sample_clip` and `sample_blend` for [multiple animations](characters.md). Unsupported channels in any clip reject the asset. Skinning transforms positions and normals on the CPU with up to four joint influences. Buffers are reused across poses.
- `upload` builds GPU resources and deduplicates shared texture references within the batch. `update` retains the index buffers and writes changed vertex buffers and uniforms. It checks that topology and texture identity are unchanged. Call `upload` to replace them. Submit before drawing the next pose. `clear` drops the buffers, bindings, attachments and CPU snapshots while preserving pipeline state. Dropping the renderer releases that state too.
- The perspective camera is right-handed, with Y up and a vertical field of view in radians. The render pass uses a 4× multisampled color and depth target and resolves to the host texture. The mesh shader evaluates GGX direct lights, hemispheric ambient light, and a procedural sky reflection. The underwater background and lighting rig are currently fixed in the shader. The separate island renderer still specializes in instanced unit boxes.

## Format boundaries

Use an opaque GLB with one embedded binary buffer. Indexed and unindexed triangle lists are supported. Use a static embedded PNG or 8-bit RGB/grayscale JPEG for base color, UV set 0, and numeric metallic and roughness factors. The renderer draws both sides and uses a repeating linear sampler. Input GLBs are limited to 128 MiB and images to 4096 × 4096. Author assets with non-singular transforms. Keep untrusted uploads outside this example.

External files, blend shapes, sparse accessors, required glTF extensions, layered or additive animation, cubic spline interpolation, normal maps, metallic-roughness maps, transparent rendering, and independent glTF sampler settings are outside this version. The three.js JSON loader has a separate, narrower box-only scope.

## Reproduce the reference

Use Node.js 22.15 or later and the three.js source checkout referenced in the [README](../README.md). The generator writes a self-contained fish with five joints, a two-second swimming cycle, five primitives and two painted textures.

```sh
node tools/reef.mjs
node tools/check-skin.mjs /path/to/three.js
cargo test --locked -p tide3d-gltf
cargo test --locked --test skin -- --nocapture
cargo run --locked --example island -- --reef-smoke
cargo run --locked --features nsh --example offscreen -- coast.png
```

The reference script uses GLTFLoader, AnimationMixer and SkinnedMesh from three.js. It stubs image decoding in Node because this test checks world-space vertex positions. The Rust test reads the checked-in samples without Node. It compares 18 vertices from five primitives at five poses with an absolute tolerance of 0.00001 per component. Rust loader tests separately exercise PNG decoding and texture lifetime.

After [setting up Playwright](../tools/web-parity.md), run `node tools/reef-smoke.mjs http://127.0.0.1:8040/ target/reef-check` with the same Chrome and Playwright environment. The script checks WebGPU, visible orange geometry, pose changes, seeking, playback, camera movement, resizing and navigation to the island and back.
