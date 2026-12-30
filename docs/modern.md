# Optional HDR and image-based lighting

The perspective renderer accepts the same `App` in a built-in window, on WebGPU and in an embedded `SceneRenderer`. Configure the effects once and adjust the scalar values at runtime.

```rust
use tide3d::prelude::*;

let mut app = App::new();
app.post = PostProcess::aces().exposure(0.95).bloom(0.35);
app.environment = Some(Environment::from_fn(|n| {
    let y = n.y.max(0.);
    [0.08 + 0.35*y, 0.11 + 0.5*y, 0.2 + 0.8*y]
}));
app.shadows = true;
app.shadow_cascades = 3;
app.shadow_radius = 32.;
```

### Color and output

By default the graph ends at `Stage::Color`. Setting `PostProcess::aces()` selects a linear RGBA16F scene target and one full-screen draw for exposure and a fitted ACES-style curve. `.bloom(strength)` adds `Stage::Bloom` before `Stage::ToneMap`. It thresholds scene highlights, downsamples to a quarter of each dimension and uses two separable blur draws. Threshold defaults to 1.0 in linear scene values, before exposure. Encoding to sRGB happens in the output shader or the surface, exactly once. The host still supplies an SDR color attachment. This path does not drive an HDR monitor.

`app.post = PostProcess::default()` releases the post chain. Changing only exposure, threshold or nonzero strength updates a uniform. A new size, output format or switch between zero and positive bloom rebuilds the chain. For a width W and height H, the single-sample targets use 8 × W × H bytes plus 16 × ceil(W/4) × ceil(H/4) with bloom, excluding multisampling, alignment and other attachments. `frame_graph().post_draws` counts the extra commands separately from scene geometry. The four-sample scene also uses the wider format.

### Lighting

`Environment::from_equirectangular(&texture)?` accepts an sRGB RGBA8 panorama, north at the top. `Environment::from_fn` takes linear radiance, including values above 1. Both synchronously bake six 8² diffuse faces and six 128² specular faces with six levels down to 4². More levels are allocated at low roughness to preserve smooth highlights. CPU convolution uses cosine-weighted diffuse samples and GGX importance sampling for rough reflection levels. Bake on setup or a worker, then clone the shared probe. A view uploads both cubes the first time the probe changes. Adjust `intensity` and Y-axis `rotation` in radians in place.

Standard materials sample the filtered sky and reflection vectors with a Fresnel approximation. The ambient light remains additive. The probe does not draw a background. Unlit and hemisphere materials retain their own responses. Skinned groups share the final exposure and bloom with the rest of the scene, but still use a separate lighting shader. The demo gives Scout a simple ground contact disk.

### Shadows and diagnostics

The default shadow uses one square up to 2048². Two or three cascades instead use 1024² layers sharing a depth range and sun direction. The outer layer covers `shadow_radius` on either side of the camera target, and each inner layer halves that width. The shader samples the tightest covering layer, blends along edges, and falls back to full sunlight outside the last layer. This is a nested orthographic layout centered on the target. It does not partition the eye frustum by distance. Every layer draws the resident opaque geometry and terrain, including offscreen casters. See `shadow_maps` and `shadow_draws`.

Run `cargo run --release --example modern`. The [readback](modern-report.json) uses a 640 × 400 scene. Each switch must change more than 100 pixels, the direct and indirect paths must agree to within 100 differing pixels and restoring the default settings must reproduce every original pixel. These are image and command checks, without timing claims.
