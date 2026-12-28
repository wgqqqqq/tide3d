//! cargo run --release --locked --features models --example virtual_geometry
//! Every comparison reads a real RGBA8 frame, including partially staged pages.
use serde_json::json;
#[path = "common/capture.rs"]
mod capture;
use capture::Host;
use tide3d::{prelude::*, virtual_geometry::GeometryBudget, wgpu as gpu};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIZE: gpu::Extent3d = gpu::Extent3d {
    width: 768,
    height: 448,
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
    let host = Host::new()?;
    let mut view = SceneRenderer::new(&host.device);
    let mut app = App::new();
    app.camera = PerspectiveCamera::new(42., 0.1, 500.).at(0., 0., 7.);
    let blank = host.capture(&mut view, &mut app)?;
    let root = app.load_bytes("reef", include_bytes!("data/reef.glb"))?;
    app.gpu_driven = false;
    let reference = host.capture(&mut view, &mut app)?;
    assert!(changed(&blank, &reference) > 0);

    // Opt in after first render. The scene and material IDs stay unchanged.
    app.virtualize(root)?;
    app.gpu_driven = true;
    app.meshlets = true;
    let cap = GeometryBudget {
        resident_bytes: 4 << 20,
        upload_bytes: 16 << 10,
        refine_pixels: 8.,
    };
    app.geometry_budget(cap)?;
    let cold = host.capture(&mut view, &mut app)?;
    let first = view.geometry_stats();
    assert!(first.reducible > 0 && first.staged_bytes > 0);
    assert_eq!(first.fine, 0);
    assert!(changed(&cold, &blank) > 0 && changed(&reference, &cold) > 0);

    // The camera moves before any page is ready. The near view requests
    // fresh pages after the obsolete partial allocation is released.
    app.camera.eye.z = 400.;
    host.capture(&mut view, &mut app)?;
    let far = view.geometry_stats();
    assert_eq!(far.requested, 0);
    assert_eq!(far.discarded, 1);
    app.camera.eye.z = 7.;

    let mut frames = 0;
    let mut total = 0;
    let mut peak = 0;
    let ready = loop {
        frames += 1;
        let image = host.capture(&mut view, &mut app)?;
        let s = view.geometry_stats();
        assert!(s.uploaded_bytes <= cap.upload_bytes && s.resident_bytes <= cap.resident_bytes);
        peak = peak.max(s.uploaded_bytes);
        total += s.uploaded_bytes;
        if s.fine == 0 {
            assert_eq!(changed(&cold, &image), 0);
        }
        if s.fine == s.reducible {
            assert_eq!(changed(&reference, &image), 0);
            break s;
        }
        assert!(frames < 100 && s.uploaded_bytes > 0, "{s:?}");
    };
    assert_eq!(total, ready.resident_bytes);
    assert_eq!(ready.selected_triangles, ready.source_triangles);
    let cached = host.capture(&mut view, &mut app)?;
    assert_eq!(view.geometry_stats().uploaded_bytes, 0);
    assert_eq!(changed(&cached, &reference), 0);
    let path = format!("{:?}", view.frame_graph().path);
    // Another view must own separate residency, even on the same device.
    let mut other = SceneRenderer::new(&host.device);
    let fresh = host.capture(&mut other, &mut app)?;
    assert_eq!(other.geometry_stats(), first);
    assert_eq!(changed(&fresh, &cold), 0);

    app.geometry_budget(GeometryBudget {
        resident_bytes: 0,
        ..cap
    })?;
    let evicted = host.capture(&mut view, &mut app)?;
    let fallback = view.geometry_stats();
    assert_eq!(fallback.evicted, ready.fine);
    assert_eq!(fallback.deferred, ready.fine);
    assert_eq!(fallback.resident_bytes, 0);
    assert_eq!(changed(&cold, &evicted), 0);
    // Repeat the promotion on ordinary per-batch indirect draws.
    app.meshlets = false;
    app.geometry_budget(GeometryBudget {
        upload_bytes: cap.resident_bytes,
        ..cap
    })?;
    let regular = host.capture(&mut view, &mut app)?;
    assert_eq!(changed(&regular, &reference), 0);
    let regular_path = format!("{:?}", view.frame_graph().path);
    app.scene = Scene::new();
    let cleared = host.capture(&mut view, &mut app)?;
    assert_eq!(changed(&blank, &cleared), 0);
    assert_eq!(view.geometry_stats().pinned_bytes, 0);
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "asset":"examples/data/reef.glb",
            "size":[SIZE.width,SIZE.height],"path":path,"second_path":regular_path,
            "triangles":{"coarse":first.coarse_triangles,"fine":ready.source_triangles},
            "bytes":{"pinned":first.pinned_bytes,"fine":ready.resident_bytes,"upload_cap":cap.upload_bytes,"peak_per_frame":peak,"warm_upload":0},
            "pages":{"primitives":ready.primitives,"refined":ready.fine,"cancelled_in_flight":far.discarded,"evicted":fallback.evicted},
            "frames_to_full":frames,
            "different_pixels":{"coarse_vs_direct":changed(&cold,&reference),"fine_vs_direct":changed(&cached,&reference),"second_path_vs_direct":changed(&regular,&reference),"after_eviction_vs_coarse":changed(&cold,&evicted)}
        }))?
    );
    Ok(())
}
