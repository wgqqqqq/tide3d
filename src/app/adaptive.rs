//! Per-view submission policy. Count active draw ranges, never individual
//! transforms. Visibility and detail selection stay on the GPU.
use super::App;

/// How the scene submits ordinary meshes. [RenderMode::Auto] is the default.
/// See [crate::SceneRenderer::frame_graph] for the path actually executed.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum RenderMode {
    /// Choose from the current batch sizes and full-detail triangle counts.
    #[default]
    Auto,
    /// Draw every instance at full detail without GPU visibility tests.
    Direct,
    /// Request GPU visibility and LOD even on small scenes. Unsupported
    /// devices and batches above device limits still use direct drawing.
    GpuDriven,
}

impl App {
    /// Override automatic selection for this scene. No geometry is re-uploaded.
    pub fn set_render_mode(&mut self, mode: RenderMode) {
        self.gpu_driven = mode != RenderMode::Direct;
        self.force_gpu = mode == RenderMode::GpuDriven;
    }

    /// The requested mode, including the legacy `gpu_driven` switch.
    pub fn render_mode(&self) -> RenderMode {
        if !self.gpu_driven {
            RenderMode::Direct
        } else if self.force_gpu {
            RenderMode::GpuDriven
        } else {
            RenderMode::Auto
        }
    }
}

#[derive(Default)]
pub(super) struct Selector {
    // A view may serve different scenes or be forced to a path for comparison.
    // Neither is a reason to inherit a previous automatic decision.
    gpu_scene: Option<usize>,
}

impl Selector {
    pub(super) fn select(
        &mut self,
        app: &App,
        indirect: bool,
        grouped: bool,
        batches: impl Iterator<Item = (u64, u64)>,
    ) -> bool {
        let previous = self.gpu_scene.take();
        match app.render_mode() {
            RenderMode::Direct => return false,
            RenderMode::GpuDriven => return true,
            RenderMode::Auto if !indirect => return false,
            RenderMode::Auto => {}
        }
        // Preserve explicit features which depend on the GPU visibility path.
        if grouped
            || app.occlusion_culling
            || app.meshlets
            || app.hierarchical_scan
            || app.terrain.is_some()
        {
            return true;
        }

        let scene = app.scene.revision().0;
        let gpu = prefer_gpu(
            batches,
            previous == Some(scene),
            cfg!(any(target_os = "ios", target_os = "android")),
        );
        self.gpu_scene = gpu.then_some(scene);
        gpu
    }
}

fn prefer_gpu(batches: impl Iterator<Item = (u64, u64)>, was_gpu: bool, mobile: bool) -> bool {
    let mut count = 0u64;
    let mut instances = 0u64;
    let mut triangles = 0u64;
    for (n, faces) in batches {
        count += 1;
        instances = instances.saturating_add(n);
        triangles = triangles.saturating_add(n.saturating_mul(faces));
    }
    // Fixed dispatch cost matters for sparse draws. High-poly meshes can
    // justify culling even at low instance counts. Use a conservative
    // triangle budget on mobile until physical-device timings are available.
    let instance_limit = 8192.max(count * 512);
    let triangle_limit = (1 << 20).max(count * 65_536) * if mobile { 4 } else { 1 };
    // A 25% lower exit threshold absorbs edits near a crossover.
    let enough = |value, limit| value >= if was_gpu { limit / 4 * 3 } else { limit };
    enough(instances, instance_limit) || enough(triangles, triangle_limit)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_mode_and_legacy_switch() {
        let mut app = App::new();
        assert_eq!(app.render_mode(), RenderMode::Auto);
        app.set_render_mode(RenderMode::GpuDriven);
        assert!(app.gpu_driven);
        app.gpu_driven = false;
        assert_eq!(app.render_mode(), RenderMode::Direct);
        app.gpu_driven = true;
        assert_eq!(app.render_mode(), RenderMode::GpuDriven);
        app.set_render_mode(RenderMode::Direct);
        assert!(!app.gpu_driven);
        app.gpu_driven = true;
        assert_eq!(app.render_mode(), RenderMode::Auto);
        app.set_render_mode(RenderMode::GpuDriven);
        app.set_render_mode(RenderMode::Auto);
        assert_eq!(app.render_mode(), RenderMode::Auto);
    }

    #[test]
    fn estimate_accounts_for_geometry_and_dispatch_density() {
        for mobile in [false, true] {
            let choose =
                |batches: &[(u64, u64)]| prefer_gpu(batches.iter().copied(), false, mobile);
            assert!(!choose(&[]));
            assert!(!choose(&[(1, 12)]));
            assert!(!choose(&[(1, 3200), (2000, 38), (2000, 42)]));
            assert!(!choose(&[(268, 144); 15]));
            assert!(choose(&[(1_000_000, 12)]));
            assert!(choose(&[(8192, 12)]));
            assert!(!choose(&[(32, 12); 256]));
            assert!(choose(&[(128, 65_536)]));
            // A very large scene must not overflow workload arithmetic.
            assert!(choose(&[(u32::MAX as u64, u32::MAX as u64 / 3); 4]));
        }
        assert!(prefer_gpu([(100, 30_000)].into_iter(), false, false));
        assert!(!prefer_gpu([(100, 30_000)].into_iter(), false, true));
    }

    #[test]
    fn hysteresis_is_local_to_automatic_selection_and_scene() {
        let mut app = App::new();
        let mut view = Selector::default();
        let mut draw = |app: &App, n| view.select(app, true, false, [(n, 12)].into_iter());
        assert!(!draw(&app, 8191));
        assert!(draw(&app, 8192));
        assert!(draw(&app, 6144));
        assert!(!draw(&app, 6143));
        assert!(draw(&app, 8192));
        assert!(!draw(&App::new(), 7500));
        app.set_render_mode(RenderMode::GpuDriven);
        assert!(draw(&app, 1));
        app.set_render_mode(RenderMode::Auto);
        assert!(!draw(&app, 7500));
        assert!(draw(&app, 9000));
        app.gpu_driven = false;
        assert!(!draw(&app, 9000));
        app.gpu_driven = true;
        assert!(!draw(&app, 7500));
    }

    #[test]
    fn auto_respects_capabilities_and_gpu_features() {
        let mut app = App::new();
        let mut view = Selector::default();
        let mut draw = |app: &App, indirect, grouped| {
            view.select(app, indirect, grouped, [(1, 12)].into_iter())
        };
        assert!(draw(&app, true, true));
        app.occlusion_culling = true;
        assert!(draw(&app, true, false));
        app.occlusion_culling = false;
        app.meshlets = true;
        assert!(draw(&app, true, false));
        assert!(!draw(&app, false, true));
        app.set_render_mode(RenderMode::Direct);
        assert!(!draw(&app, true, true));
        app.set_render_mode(RenderMode::Auto);
        assert!(!view.select(&app, false, false, [(1_000_000, 12)].into_iter()));
    }
}
