# Materials and lighting

Give an object a material with `Object::material`. Reusing a material ID lets one edit change every object that uses it. With the `app` feature, this scene runs in a desktop window or the WebGPU starter.

```rust
use tide3d::prelude::*;

fn main() -> AppResult {
    let mut app = App::new();
    let brass = app.add_material(StandardMaterial::new()
        .color(0xffb762)
        .metallic(0.95)
        .roughness(0.23));

    app.add(Object::sphere(0xffffff).material(brass).at(-0.58, 0., 0.));
    app.add(Object::torus(0xffffff).material(brass).at(0.58, 0., 0.));
    app.add_light(SunLight::new(0xfff5e3, 3.7).from(-1., 1., 1.))?;
    app.add_light(PointLight::new(0x60ceff, 10.).at(1.3, 0.9, -1.).range(4.))?;

    app.run(move |app, time| {
        app.material(brass).roughness = 0.4 + 0.3 * time.elapsed.sin();
    })
}
```

The two shapes share one material. Changing its roughness uploads 48 bytes and leaves the instance buffers alone. To give just one object a different material, keep its node handle and call `app.object(node).set_material(other_id)`. Objects of the same geometry can use different material IDs in the same draw.

## Surface response

- Hex colors such as `0xffb762` are sRGB. The renderer converts the object's tint, material color and base map to linear RGB and multiplies them together. Start with a white tint to see the material color alone. Use `.linear_color([r, g, b])` for an existing linear factor.
- `StandardMaterial::new()` is a white dielectric with roughness 0.65. Metallic and roughness each take values from zero to one. The shader applies a roughness floor of 0.08 to bound very sharp highlights. It combines a GGX distribution, height-correlated Smith visibility and Schlick Fresnel. The environment uses a smooth sky approximation. Bright highlights roll off together to preserve hue.
- `.emissive(0xff7230, 1.5)` adds light to the surface itself. Use a separate point light to illuminate nearby geometry. `.unlit()` shows the base color and emission independently of the scene lights, useful for signs and color charts.
- An object without an assigned material keeps the original studio appearance while `app.lighting == Lighting::default()`. Changing the lighting gives these objects the default dielectric material. Objects with explicit materials always use their own settings.
- The pass renders opaque surfaces on both sides. It uses a single base color texture per geometry batch. Texture alpha is ignored. Shadow maps, normal maps, environment textures and bloom are outside this pass.

## Lights

`app.add_light` replaces the ambient light or sun and appends a point light or spotlight. To start with no illumination, set `app.lighting = Lighting::dark()`. Modify the public light fields from a frame callback to animate them.

| Source | Example | Behavior |
| --- | --- | --- |
| Ambient | `AmbientLight::new(0xd9e7ff, 0.42)` | Tints the diffuse ambient term and the sky reflection |
| Sun | `SunLight::new(0xffedd7, 3.4).from(-1., 1., 1.)` | The nonzero vector points from the scene toward the light |
| Point | `PointLight::new(0x53aaff, 5.).at(1., 2., 0.).range(6.)` | Inverse-square attenuation with a smooth cutoff, or unlimited reach when range is zero |
| Spot | `SpotLight::new(0xffcc88, 35.).at(1., 4., 1.).target(0., 0., 0.).cone(0.6, 0.25)` | Unshadowed cone, with `.range(0.)` for unlimited reach and `.decay(2.)` for inverse-square falloff by default |

The renderer accepts one ambient light, one sun and up to eight point lights and spotlights combined. Intensities are nonnegative linear multipliers. The renderer checks numeric values before writing uniforms. `app.try_add_material` reports a full material table and `app.add_light` reports a full list of local lights.

The outer half-angle is in radians, greater than zero and at most π/2. Penumbra is a fraction from zero (hard edge) to one (soft falloff from the axis). The inner angle is `angle * (1 - penumbra)`. Position and target are distinct world-space points. Distance and decay are finite and nonnegative.

The live three.js adapter accepts multiple `HemisphereLight` objects. Each world-space light position defines the sky axis. Rust combines their linear sky and ground colors into three affine functions of the surface normal. This keeps diffuse shading cost independent of the number of hemispheres. The specular response uses an approximate filtered horizon for the primary upward light and a directional gradient for the others. A secondary `DirectionalLight` uses a normalized axis so changing the world origin preserves its lighting.

`renderer.lighting = new THREE.DynamicLighting()` on `@tide3d/three/webgpu` enables a separate list of 64 unshadowed point lights. Rust packs their position, range, linear radiance and decay into two vectors per light. The fragment shader evaluates them alongside the ordinary direct lights. No per-light pipeline variants are generated. Shadow casters, spotlights and additional directional lights still use the regular eight slots. The native Rust `App` API retains its existing local light budget.

Run `cargo test --locked -p tide3d --test three_shadows -- --ignored --test-threads=1` on a GPU. The dynamic light test draws a shadowed red point and compares one green fill light with 64 identical points at one sixty-fourth of its intensity. It checks a line of 64 pixels, requires the red channel to match exactly and allows one code value of green error. The test also checks that the 65th point fails validation and removing lights clears the fill.

Use the same light from `@tide3d/three`. Add the target to the scene so it follows parent transforms. Moving the light or target updates the beam on the next render. The three.js adapter lets one spotlight project an RGBA8 texture using `map`. Independent directional and spot shadows each cost one layer. Each point shadow needs six faces. A view supports up to 12 layers. See the [adapter limits](../packages/three/README.md#directional-lights-and-shadows).

```ts
const beam = new THREE.SpotLight(0xffcc88, 35, 0, 0.6, 0.25, 2);
beam.position.set(1, 4, 1);
beam.target.position.set(0, 0, 0);
scene.add(beam, beam.target);
```

## Using the renderer directly

[DrivenRenderer](driven.md) reads an instance's first three color bytes as sRGB and its fourth byte as a material slot. Slots 0 through 254 index the slice passed to `renderer.set_lighting(queue, &lights, &materials)?`. Unused slots contain the default dielectric. The reserved slot 255 follows the studio rule above. Keep IDs local to their app.

Upload a mesh with a top-down RGBA8 image in `high.material.texture` to apply a base color map at both levels of detail. Provide finite UVs on both meshes. The sampler repeats along each axis and uses bilinear filtering on one mip level. Untextured geometry shares a white fallback. `StandardMaterial::from(&high.material)` copies linear RGB, metallic and roughness into a material table entry.

The fragment shader reads a 13,872-byte uniform buffer separate from the camera buffer. The last 1,024 bytes hold the immutable 16 × 16 GGX scale and bias table generated by [build.rs](../build.rs). The three.js scene adapter uses this table to integrate reflected ambient and hemisphere light, including on fully metallic surfaces without an environment texture. The Rust App studio model retains its own lighting response. The default table and lighting are initialized once. A light edit writes the 304-byte header and another 256 bytes if either the previous or current frame uses spotlights. A material edit writes the range from the first through the last changed 48-byte entry. An unchanged frame writes zero lighting bytes. Inspect `SceneRenderer::lighting_bytes()` or the byte count returned by `DrivenRenderer::set_lighting`. Each frame must be submitted before recording another view with the same renderer.

## Offscreen check

```sh
cargo run --release --locked --example light_check -- target/lights.png
cargo run --release --locked --example light_check -- --direct-only
```

The [check](../examples/light_check.rs) draws ten objects in two batches. It checks spotlight aim, penumbra, range, decay and reuse of a former spotlight slot by a point light on a separate plane. It also tests point lighting, emission, invalid updates, texture orientation, sRGB conversion, the last material slot and clearing the table. On a GPU-driven device it requires the full-detail output to match direct drawing pixel for pixel. The second command requests a device profile with no compute or storage buffers. Omit the PNG path to run without saving an image.

A release run on an Apple M4 with Metal found zero differing pixels between full-detail GPU-driven and direct rendering. Enabling the two point lights changed 85,955 pixels. Both device profiles passed the four texture probes and reported 304 bytes for the light edit, 48 bytes for a single material edit and zero bytes for an unchanged lighting state.

## Built-in shape maps and diffuse shading

`app.set_texture(Geometry::Box, texture)` accepts a `Texture` or `Arc<Texture>` with top-left RGBA8 pixels. This replaces the shared sRGB map for every built-in box in the app. `app.clear_texture(Geometry::Box)` restores white. Changing the binding leaves instance buffers and visibility intact. A map with power-of-two dimensions uses a linear-light mip chain and trilinear sampling. Other sizes and GLB textures retain single-level filtering. The renderer ignores alpha.

For a diffuse material lit only by a sky and ground, use `StandardMaterial::new().hemisphere(0xffffff, 0x888888, 3.)`. This mixes the linear sky and ground colors by surface normal Y and multiplies diffuse reflectance by the incident irradiance divided by π. The mode replaces the scene lights. Calling `unlit()` selects unlit shading instead. See the [instancing and raycasting port](../examples/common/instancing_raycast.rs).
