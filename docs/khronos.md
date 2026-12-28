# Khronos glTF asset regression suite

Run the suite from the repository root with Python 3, curl and Cargo. The first command downloads 16 original GLB files (2,980,000 bytes) into `target/khronos/`, validates their lengths and SHA-256 digests and checks the Rust decoder. The second repeats the check using only the local asset and Cargo caches.

```sh
python3 tools/khronos.py
python3 tools/khronos.py --offline > target/khronos/report.json
```

Pass `--fetch-only` to populate the asset cache or combine it with `--offline` to verify the cache alone. A missing or corrupt file stops offline execution before decoding. Online downloads use a temporary directory and replace cached bytes only after verification. No model files are checked in. The [manifest](../tools/khronos.json) pins the upstream revision, size, SHA-256 and independently reviewable expectations for each sample.

The [Rust check](../crates/tide3d-gltf/examples/khronos.rs) writes JSON to stdout and exits unsuccessfully on any mismatch, including an unexpected success or the wrong rejection reason. After a verified download, run it directly with `cargo run --locked --offline -p tide3d-gltf --example khronos`. Direct invocation checks length and decoding. Use the Python entry point for SHA-256 verification.

## Results

The [recorded run](khronos-report.json) decoded **13** files and matched **3** expected rejections with **0** unexpected outcomes. It exercises CPU decoding and sampling. It does not measure rendering or certify glTF conformance.

For each decoded file the check inspects triangle indices, vertex counts, unique metallic/roughness pairs, reflected transforms, nonconstant RGBA textures and skin bindings. The report lists each distinct texture width/height pair once. It samples the first clip at 0%, 25%, 50%, 75% and 100%, checks normals and finite values, distinguishes rigid motion from deformation and seeks back to the initial pose. The report counts each instantiated primitive, including repeated accessors. Missing normals expand a mesh into flat-shaded triangles.

## Check drawing on a GPU

After validating the downloads, run `cargo run --release --locked --features models --example model_check -- --khronos` on a device supporting GPU culling. The [GPU check](../examples/model_check.rs) frames the initial world bounds, checks coverage against a blank frame, then compares resolved 512 × 320 pixels across direct, GPU-driven and grouped-when-eligible rendering. Each sample replaces the preceding scene in one renderer.

The [M4 Metal run](khronos-gpu.json) showed nonempty coverage and zero pixel differences for all 13 decoded samples. MetalRoughSpheresNoTextures exercised the grouped path with 123 primitive batches. The smaller files exercised the ordinary indirect path and fallback. This checks agreement within Tide3D at the initial pose. It does not compare against Khronos reference images or verify full animation playback on the GPU.

## Provenance and attribution

The unmodified samples come from [KhronosGroup/glTF-Sample-Assets at 6927e3f](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/6927e3f720516e33929f0361d564a2c075f4b3d2). Each sample name links to its upstream attribution record. The downloader selects the `Models/<name>/glTF-Binary/<name>.glb` variant. Standard license links are [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/legalcode) and [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/legalcode).

| Sample | Expected coverage | Credits and terms |
| --- | --- | --- |
| [Box][Box] | Indexed geometry, 12 triangles | Cesium 2017, CC BY 4.0 |
| [BoxInterleaved][BoxInterleaved] | Shared vertex stride, same counts as Box | Cesium 2017, CC BY 4.0 |
| [BoxTextured][BoxTextured] | 256 × 256 PNG | Cesium 2017, CC BY 4.0 and [Cesium logo][logo] |
| [BoxTexturedNonPowerOfTwo][BoxTexturedNonPowerOfTwo] | 211 × 211 PNG | Cesium 2017, CC BY 4.0 and [Cesium logo][logo] |
| [Duck][Duck] | 512 × 512 PNG | Sony 2006, [SCEA Shared Source License 1.0][scea] |
| [NegativeScaleTest][NegativeScaleTest] | Four mirrored transforms | Ed Mackey, Analytical Graphics, Inc. 2023, CC BY 4.0 |
| [MetalRoughSpheresNoTextures][MetalRoughSpheresNoTextures] | 49 metallic/roughness pairs across 123 primitives | Krill Gavrilov 2019, CAD generated using Open CASCADE Technology, CC0 1.0 |
| [BoxAnimated][BoxAnimated] | Two rigid meshes, LINEAR animation | Cesium 2017, CC BY 4.0 |
| [InterpolationTest][InterpolationTest] | First clip only, STEP scale | Khronos 2017, CC0 1.0 |
| [RiggedSimple][RiggedSimple] | 2-joint skin | Cesium 2017, CC BY 4.0 |
| [RiggedFigure][RiggedFigure] | 19-joint skin | Cesium 2017, CC BY 4.0 |
| [CesiumMan][CesiumMan] | 19-joint skin and 1024 × 1024 JPEG | Cesium 2017, CC BY 4.0 and [Cesium logo][logo] |
| [Fox][Fox] | 24-joint skin, generated normals, first clip only | Model by PixelMannen 2014, CC0 1.0. Rig and animation by tomkranis 2014, conversion by @AsoboStudio and @scurest 2017, CC BY 4.0 |
| [AnimatedMorphCube][AnimatedMorphCube] | Reject morph animation | Microsoft 2017, CC0 1.0 |
| [BoxVertexColors][BoxVertexColors] | Reject COLOR_0 | Marco Hutter 2023, CC0 1.0 |
| [NormalTangentTest][NormalTangentTest] | Reject additional material maps | Ed Mackey, Analytical Graphics, Inc. 2018, CC0 1.0 |

The Cesium mark has a separate [upstream notice][logo] credited to Cesium 2015. See the [glTF 2.0 specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html) for format semantics. This loader accepts embedded base-color PNGs and 8-bit RGB or grayscale JPEGs up to 4096 × 4096. Cubic interpolation, later clips, vertex colors, morph animation and normal maps remain outside the tested decoding subset.

[AnimatedMorphCube]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/AnimatedMorphCube/metadata.json
[Box]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/Box/metadata.json
[BoxAnimated]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/BoxAnimated/metadata.json
[BoxInterleaved]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/BoxInterleaved/metadata.json
[BoxTextured]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/BoxTextured/metadata.json
[BoxTexturedNonPowerOfTwo]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/BoxTexturedNonPowerOfTwo/metadata.json
[BoxVertexColors]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/BoxVertexColors/metadata.json
[CesiumMan]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/CesiumMan/metadata.json
[Duck]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/Duck/metadata.json
[Fox]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/Fox/metadata.json
[InterpolationTest]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/InterpolationTest/metadata.json
[MetalRoughSpheresNoTextures]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/MetalRoughSpheresNoTextures/metadata.json
[NegativeScaleTest]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/NegativeScaleTest/metadata.json
[NormalTangentTest]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/NormalTangentTest/metadata.json
[RiggedFigure]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/RiggedFigure/metadata.json
[RiggedSimple]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/RiggedSimple/metadata.json
[logo]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/LICENSES/LicenseRef-LegalMark-Cesium.txt
[scea]: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/LICENSES/SCEA.txt
