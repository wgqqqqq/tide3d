//! Per-view submission policy. Count active draw ranges, never individual
//! transforms. Visibility and detail selection stay on the GPU.
use super::App;
use crate::driven::Workload;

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

// A request, before feature-specific fallbacks in the renderer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Selection {
    Direct,
    PerBatch,
    Grouped,
}

#[derive(Default, Clone)]
pub(super) struct Selector {
    // Forced paths and scene switches reset the Schmitt thresholds.
    previous: Option<(usize, Selection)>,
}

impl Selector {
    pub(super) fn apply(
        &mut self,
        renderer: &mut crate::driven::DrivenRenderer,
        app: &App,
        grouped: bool,
    ) {
        let selection = self.select(
            app,
            renderer.indirect_available(),
            grouped,
            renderer.workload(),
        );
        renderer.set_gpu_driven(selection != Selection::Direct);
        renderer.set_grouped_culling(selection == Selection::Grouped);
    }

    pub(super) fn select(
        &mut self,
        app: &App,
        indirect: bool,
        request_grouped: bool,
        workload: Workload,
    ) -> Selection {
        use Selection::*;
        let previous = self.previous.take();
        match app.render_mode() {
            RenderMode::Direct => return Direct,
            RenderMode::Auto if !indirect || workload.oversized => return Direct,
            _ if request_grouped => return Grouped,
            RenderMode::GpuDriven => return PerBatch,
            RenderMode::Auto => {}
        }
        // These features retain their existing capability checks. Hi-Z and
        // meshlet selection already imply a shared table in the renderer.
        if app.occlusion_culling || app.meshlets || app.hierarchical_scan || app.terrain.is_some() {
            return PerBatch;
        }
        let scene = app.scene.revision().0;
        let last = previous
            .filter(|(id, _)| *id == scene)
            .map(|(_, path)| path);
        let selection = choose(
            workload,
            last,
            cfg!(any(target_os = "ios", target_os = "android")),
        );
        self.previous = Some((scene, selection));
        selection
    }
}

fn choose(work: Workload, last: Option<Selection>, mobile: bool) -> Selection {
    use Selection::*;
    // Only the path actually selected last time benefits from a 25% lower
    // exit threshold. Losing eligibility is always an immediate exit.
    let enough = |path, value, limit| {
        value
            >= if last == Some(path) {
                limit / 4 * 3
            } else {
                limit
            }
    };
    let count = work.batches as u64;
    // A shared dispatch amortizes CPU and GPU setup across many distinct
    // high-detail meshes. Keep small props and low-poly layouts direct.
    if work.groupable
        && enough(Grouped, count, 128)
        && enough(
            Grouped,
            work.triangles,
            if mobile { 1 << 21 } else { 1 << 20 },
        )
    {
        return Grouped;
    }

    // Preserve the dense instancing thresholds for the independent scans.
    let instance_limit = 8192.max(count.saturating_mul(512));
    let triangle_limit = (1 << 20)
        .max(count.saturating_mul(65_536))
        .saturating_mul(if mobile { 4 } else { 1 });
    if enough(PerBatch, work.instances, instance_limit)
        || enough(PerBatch, work.triangles, triangle_limit)
    {
        PerBatch
    } else {
        Direct
    }
}

#[cfg(test)]
mod tests {
    use super::{Selection::*, *};

    fn work(batches: &[(u64, u64)]) -> Workload {
        Workload::estimate(
            batches.iter().map(|&(n, faces)| (n, faces, 1, true)),
            usize::MAX,
        )
    }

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
            let choose = |batches: &[(u64, u64)]| choose(work(batches), None, mobile) == PerBatch;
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
        assert_eq!(choose(work(&[(100, 30_000)]), None, false), PerBatch);
        assert_eq!(choose(work(&[(100, 30_000)]), None, true), Direct);
    }

    #[test]
    fn hysteresis_is_local_to_automatic_selection_and_scene() {
        let mut app = App::new();
        let mut view = Selector::default();
        let mut draw = |app: &App, n| view.select(app, true, false, work(&[(n, 12)])) == PerBatch;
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
            view.select(app, indirect, grouped, work(&[(1, 12)])) != Direct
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
        assert_eq!(
            view.select(&app, false, false, work(&[(1_000_000, 12)])),
            Direct
        );
    }

    #[test]
    fn grouped_is_conservative_and_respects_table_limits() {
        let singles = || std::iter::repeat_n((1, 9252, 1, true), 405);
        for mobile in [false, true] {
            let auto = |work| choose(work, None, mobile);
            assert_eq!(auto(Workload::estimate(singles(), 405)), Grouped);
            assert_eq!(auto(Workload::estimate(singles(), 404)), Direct);
            assert_eq!(auto(work(&[(1, 12); 405])), Direct);
            assert_eq!(auto(work(&[(1, 30_000); 127])), Direct);
            for other in [(1, 100, 2, true), (2, 100, 1, true), (1, 100, 1, false)] {
                let mixed = Workload::estimate(singles().chain([other]), 512);
                assert_eq!(choose(mixed, Some(Grouped), mobile), Direct);
            }
        }
        let middle = work(&[(1, 8192); 128]);
        assert_eq!(choose(middle, None, false), Grouped);
        assert_eq!(choose(middle, None, true), Direct);
        assert_eq!(
            choose(work(&[(1, 8192); 96]), Some(Grouped), false),
            Grouped
        );
        assert_eq!(choose(work(&[(1, 8191); 96]), Some(Grouped), false), Direct);
    }

    #[test]
    fn grouped_history_never_leaks_into_forced_paths_or_another_scene() {
        let mut app = App::new();
        let large = work(&[(1, 10_000); 405]);
        let edge = work(&[(1, 24_000); 96]);
        let mut view = Selector::default();
        assert_eq!(view.select(&app, true, false, large), Grouped);
        assert_eq!(view.select(&app, true, false, edge), Grouped);
        assert_eq!(view.select(&App::new(), true, false, edge), Direct);
        assert_eq!(view.select(&app, true, false, large), Grouped);
        assert_eq!(
            view.select(&app, true, false, work(&[(1, 24_000); 95])),
            Direct
        );
        assert_eq!(view.select(&app, false, false, large), Direct);
        app.set_render_mode(RenderMode::GpuDriven);
        assert_eq!(view.select(&app, true, false, large), PerBatch);
        assert_eq!(view.select(&app, true, true, large), Grouped);
        app.set_render_mode(RenderMode::Auto);
        assert_eq!(view.select(&app, true, false, edge), Direct);
        app.set_render_mode(RenderMode::Direct);
        assert_eq!(view.select(&app, true, true, large), Direct);
    }
}
