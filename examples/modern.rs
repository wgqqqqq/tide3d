//! Metal / Vulkan / D3D12 readback of the optional perspective passes.
#[path = "common/capture.rs"]
mod capture;
use tide3d::{driven::Stage, prelude::*, wgpu as gpu};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIZE: gpu::Extent3d = gpu::Extent3d {
    width: 640,
    height: 400,
    depth_or_array_layers: 1,
};
fn changed(a: &[u8], b: &[u8]) -> usize {
    a.as_chunks::<4>()
        .0
        .iter()
        .zip(b.as_chunks::<4>().0)
        .filter(|(a, b)| a != b)
        .count()
}
fn main() -> Result<()> {
    let host = capture::Host::new()?;
    let mut view = SceneRenderer::new(&host.device);
    let mut app = App::new();
    app.set_render_mode(RenderMode::GpuDriven);
    app.camera = PerspectiveCamera::new(40., 0.1, 50.).at(1., 2., 6.);
    app.lighting = Lighting::dark();
    app.add_light(SunLight::new(0xffdfb0, 2.).from(-1., 2., 1.))?;
    app.add(
        Object::cube(0x779ac3)
            .at(0., -0.58, 0.)
            .scale(10., 0.16, 8.),
    );
    for i in 0..3 {
        let m = app.add_material(
            StandardMaterial::new()
                .metallic(0.85)
                .roughness(0.12 + 0.4 * i as f32),
        );
        app.add(
            Object::sphere(0xffdda0)
                .at((i as f32 - 1.) * 1.55, 0.2, 0.)
                .scale(1.4, 1.4, 1.4)
                .material(m),
        );
    }
    let lamp = app.add_material(StandardMaterial::new().emissive(0x67caff, 16.));
    app.add(
        Object::cube(0x85c4ff)
            .at(0., 1.3, 0.)
            .scale(3., 0.09, 0.09)
            .material(lamp),
    );
    let base = host.capture(&mut view, &mut app)?;
    assert_eq!(view.frame_graph().post_draws, 0);
    app.post = PostProcess::aces();
    let hdr = host.capture(&mut view, &mut app)?;
    assert_eq!(view.frame_graph().post_draws, 1);
    app.post = app.post.bloom(0.6);
    let bloom = host.capture(&mut view, &mut app)?;
    assert!(
        view.frame_graph()
            .stages()
            .ends_with(&[Stage::Color, Stage::Bloom, Stage::ToneMap])
    );
    assert_eq!(view.frame_graph().post_draws, 4);
    app.post.exposure = 0.55;
    let dim = host.capture(&mut view, &mut app)?;
    app.environment = Some(Environment::from_fn(|d| {
        [0.3, 0.6, 1.].map(|v| v * (1. + d.x).powi(3))
    }));
    let lit = host.capture(&mut view, &mut app)?;
    app.environment.as_mut().unwrap().rotation = 2.;
    let turned = host.capture(&mut view, &mut app)?;
    app.shadows = true;
    app.shadow_radius = 12.;
    app.shadow_cascades = 3;
    let shadow = host.capture(&mut view, &mut app)?;
    assert_eq!(view.frame_graph().shadow_maps, 3);
    app.shadow_cascades = 1;
    host.capture(&mut view, &mut app)?;
    assert_eq!(view.frame_graph().shadow_maps, 1);
    app.gpu_driven = false;
    app.shadow_cascades = 3;
    let direct = host.capture(&mut view, &mut app)?;
    let delta = changed(&direct, &shadow);
    assert!(delta < 100, "direct / indirect mismatch: {delta} pixels");
    app.gpu_driven = true;
    app.environment = None;
    app.shadows = false;
    app.post = Default::default();
    let after = host.capture(&mut view, &mut app)?;
    assert_eq!(changed(&base, &after), 0);
    let diffs = [
        changed(&base, &hdr),
        changed(&hdr, &bloom),
        changed(&bloom, &dim),
        changed(&dim, &lit),
        changed(&lit, &turned),
        changed(&turned, &shadow),
    ];
    assert!(diffs.iter().all(|&v| v > 100), "{diffs:?}");
    println!(
        "{}",
        serde_json::json!({"adapter":host.device.adapter_info().name,"pixels_changed":{"hdr":diffs[0],"bloom":diffs[1],"exposure":diffs[2],"ibl":diffs[3],"rotation":diffs[4],"shadows":diffs[5]},"shadow_maps":3,"direct_delta":delta,"restore_delta":0})
    );
    Ok(())
}
