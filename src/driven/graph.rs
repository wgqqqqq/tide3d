//! Precompiled schedules for the perspective renderer. The selected color path determines
//! which producers must run. Cached command buffers are imported resources.

use super::post::Mode;
use crate::render_graph::RenderGraph;
use std::sync::OnceLock;

/// The path actually used after applying feature and scene limits.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum RenderPath {
    #[default]
    Direct,
    Instanced,
    Grouped,
    HiZ,
    Meshlets,
    MeshletsHiZ,
    /// GPU visibility with fixed-size, vertex-masked draws on the iOS simulator.
    Masked,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Resource {
    Instances,
    Depth,
    Pyramid,
    Poses,
    ShadowMap,
    Terrain,
    Commands,
    Hdr,
    Bloom,
    Output,
}

fn schedule(
    path: RenderPath,
    planar: bool,
    animated: bool,
    shadows: bool,
    terrain: bool,
    post: Mode,
) -> Vec<Stage> {
    let mut graph = RenderGraph::default();
    graph.pass(Stage::Planar, [], Resource::Instances);
    graph.pass(Stage::Depth, [Resource::Instances], Resource::Depth);
    graph.pass(Stage::Pyramid, [Resource::Depth], Resource::Pyramid);
    let visibility = match path {
        RenderPath::Instanced => Stage::InstanceVisibility,
        RenderPath::Meshlets | RenderPath::MeshletsHiZ => Stage::MeshletVisibility,
        _ => Stage::GroupedVisibility,
    };
    let depth =
        matches!(path, RenderPath::HiZ | RenderPath::MeshletsHiZ).then_some(Resource::Pyramid);
    graph.pass(
        visibility,
        depth.into_iter().chain([Resource::Instances]),
        Resource::Commands,
    );
    graph.pass(Stage::Terrain, [], Resource::Terrain);
    graph.pass(Stage::Animation, [], Resource::Poses);
    graph.pass(Stage::Shadows, [Resource::Instances], Resource::ShadowMap);
    graph.pass(
        Stage::Color,
        [
            Resource::Instances,
            Resource::Commands,
            Resource::Terrain,
            Resource::Poses,
            Resource::ShadowMap,
        ],
        if post == Mode::Off {
            Resource::Output
        } else {
            Resource::Hdr
        },
    );
    if post == Mode::Bloom {
        graph.pass(Stage::Bloom, [Resource::Hdr], Resource::Bloom);
    }
    if post != Mode::Off {
        graph.pass(
            Stage::ToneMap,
            [Resource::Hdr]
                .into_iter()
                .chain((post == Mode::Bloom).then_some(Resource::Bloom)),
            Resource::Output,
        );
    }
    let mut imports = Vec::new();
    if !planar {
        imports.push(Resource::Instances);
    }
    if path == RenderPath::Direct {
        imports.push(Resource::Commands);
    }
    if !terrain {
        imports.push(Resource::Terrain);
    }
    if !shadows {
        imports.push(Resource::ShadowMap);
    }
    if !animated {
        imports.push(Resource::Poses);
    }
    graph
        .compile(Resource::Output, &imports)
        .expect("built-in render graph")
}

/// Stages recorded on the host's encoder, in execution order.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    Planar,
    Depth,
    Pyramid,
    GroupedVisibility,
    MeshletVisibility,
    InstanceVisibility,
    Terrain,
    Animation,
    Shadows,
    Color,
    Bloom,
    ToneMap,
}

/// Diagnostics for the last perspective frame. DrawStats counts color calls only.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct FrameGraph {
    stages: &'static [Stage],
    pub path: RenderPath,
    /// Actual main color/depth sample count before resolve.
    pub samples: u32,
    /// Color, refraction capture and shadow pipelines created by this draw.
    /// Counts wgpu requests, independent of any backend compiler cache.
    pub raster_pipeline_creations: usize,
    /// Resident entries in the shared raster cache after this draw (at most 128).
    pub raster_pipeline_count: usize,
    /// Opaque Direct draws first recorded into a render bundle on this frame.
    pub bundle_recorded_draws: usize,
    /// Opaque Direct draws reused from an existing render bundle.
    pub bundle_replayed_draws: usize,
    /// New per-batch instance visibility pipelines on this draw.
    pub instance_pipeline_creations: usize,
    /// Retained per-batch instance visibility pipelines (at most six).
    pub instance_pipeline_count: usize,
    /// The draw allocated a new set of refraction attachments.
    pub transmission_allocated: bool,
    pub terrain: crate::TerrainStats,
    pub meshlet_parents: u32,
    pub meshlets: u32,
    pub meshlet_dispatches: u32,
    /// Compact planar streams expanded before depth, visibility or raster.
    /// Counted separately from [Self::visibility_dispatches].
    pub planar_dispatches: u32,
    /// Number of instances classified from four planar matrix lanes this frame.
    pub planar_classified: usize,
    /// Writes to the main camera and surface uniform. Light and shadow buffers are separate.
    pub view_bytes: usize,
    pub view_writes: usize,
    /// Shadow matrix uniforms only, one write per updated layer.
    pub shadow_bytes: usize,
    pub shadow_writes: usize,
    /// Light and material writes since the previous draw, excluding device initialization.
    pub lighting_bytes: usize,
    pub lighting_writes: usize,
    /// CPU instance payloads since the previous draw, including compact poses
    /// and flow seeds. Excludes configuration and compute-generated outputs.
    pub instance_bytes: usize,
    pub instance_writes: usize,
    /// Indexed mesh source uploads since the previous draw. Counts vertex
    /// and index buffer initializations and dynamic writes. Excludes textures,
    /// streaming pages, terrain, compute inputs and GPU-produced vertices.
    pub geometry_bytes: usize,
    pub geometry_writes: usize,
    /// Optional host accounting for sampled single-level RGBA8 base maps.
    /// The Rust renderer does not observe uploads made by the host itself.
    pub texture_bytes: usize,
    pub texture_writes: usize,
    /// Actual dispatches in the per-batch instance visibility stage.
    /// Reused visibility lists require no dispatches.
    pub instance_dispatches: u32,
    /// Per-batch visibility workspaces first allocated during this draw.
    pub instance_allocations: usize,
    /// One shared frustum or Hi-Z dispatch, zero on a cache hit.
    pub grouped_dispatches: u32,
    pub crowd_draws: usize,
    pub crowd_actors: usize,
    pub shadow_draws: usize,
    pub shadow_maps: usize,
    pub post_draws: usize,
    pub depth_draws: usize,
    pub depth_triangles: u64,
    pub pyramid_dispatches: u32,
}

impl FrameGraph {
    /// Actual dispatches for ordinary mesh visibility and detail selection.
    /// Excludes depth pyramid, terrain and animation work.
    pub fn visibility_dispatches(&self) -> u32 {
        self.instance_dispatches + self.grouped_dispatches + self.meshlet_dispatches
    }

    pub fn stages(&self) -> &'static [Stage] {
        self.stages
    }

    pub(super) fn compile(
        path: RenderPath,
        needs_visibility: bool,
        planar: bool,
        animated: bool,
        shadows: bool,
        terrain: bool,
        post: Mode,
    ) -> Self {
        // A cache hit imports the same command resource as the direct path.
        // Keep the actual draw path in diagnostics even when its producer is pruned.
        static PLANS: [OnceLock<Vec<Stage>>; 288] = [const { OnceLock::new() }; 288];
        let producer = if path == RenderPath::Masked && needs_visibility {
            RenderPath::Instanced
        } else if needs_visibility {
            path
        } else {
            RenderPath::Direct
        };
        let stages = PLANS[144 * usize::from(planar)
            + 48 * post as usize
            + 8 * (producer as usize)
            + 4 * usize::from(animated)
            + 2 * usize::from(shadows)
            + usize::from(terrain)]
        .get_or_init(|| schedule(producer, planar, animated, shadows, terrain, post));
        Self {
            stages,
            path,
            ..Default::default()
        }
    }
}

#[cfg(test)]
fn plan(
    path: RenderPath,
    visibility: bool,
    animation: bool,
    shadows: bool,
    terrain: bool,
    post: Mode,
) -> FrameGraph {
    FrameGraph::compile(path, visibility, false, animation, shadows, terrain, post)
}

#[test]
fn planar_expands_before_every_consumer() {
    use Stage::*;
    let stages = |path, visibility| {
        FrameGraph::compile(path, visibility, true, false, true, false, Mode::Off).stages()
    };
    assert_eq!(stages(RenderPath::Direct, false), [Planar, Shadows, Color]);
    assert_eq!(
        stages(RenderPath::Masked, true),
        [Planar, InstanceVisibility, Shadows, Color]
    );
    assert_eq!(
        stages(RenderPath::HiZ, true),
        [Planar, Depth, Pyramid, GroupedVisibility, Shadows, Color]
    );
    assert_eq!(
        stages(RenderPath::Instanced, false),
        [Planar, Shadows, Color]
    );
}

#[test]
fn schedule_prunes_depth_and_visibility_on_cache_hits() {
    use Stage::*;
    assert_eq!(
        plan(RenderPath::Direct, false, false, true, true, Mode::Off).stages(),
        [Terrain, Shadows, Color]
    );
    assert_eq!(
        plan(RenderPath::Direct, false, false, true, false, Mode::Off).stages(),
        [Shadows, Color]
    );
    assert_eq!(
        plan(RenderPath::MeshletsHiZ, true, true, false, false, Mode::Off).stages(),
        [Depth, Pyramid, MeshletVisibility, Animation, Color]
    );
    assert_eq!(
        plan(RenderPath::Meshlets, true, false, false, false, Mode::Off).stages(),
        [MeshletVisibility, Color]
    );
    assert_eq!(
        plan(RenderPath::HiZ, false, true, false, false, Mode::Off).stages(),
        [Animation, Color]
    );
    assert_eq!(
        plan(RenderPath::HiZ, true, true, false, false, Mode::Off).stages(),
        [Depth, Pyramid, GroupedVisibility, Animation, Color]
    );
    let masked = plan(RenderPath::Masked, true, false, false, false, Mode::Off);
    assert_eq!(masked.path, RenderPath::Masked);
    assert_eq!(masked.stages(), [InstanceVisibility, Color]);
    let cached = plan(RenderPath::Masked, false, false, false, false, Mode::Off);
    assert_eq!(cached.path, RenderPath::Masked);
    assert_eq!(cached.stages(), [Color]);
    let full = plan(RenderPath::HiZ, true, false, false, false, Mode::Off);
    assert_eq!(full.stages(), [Depth, Pyramid, GroupedVisibility, Color]);
    let reused = plan(RenderPath::HiZ, false, false, false, false, Mode::Off);
    assert_eq!(reused.path, RenderPath::HiZ);
    assert_eq!(reused.stages(), [Color]);
    assert_eq!(
        plan(RenderPath::Grouped, true, false, false, false, Mode::Off).stages(),
        [GroupedVisibility, Color]
    );
    assert_eq!(
        plan(RenderPath::Instanced, true, false, false, false, Mode::Off).stages(),
        [InstanceVisibility, Color]
    );
    assert_eq!(
        plan(RenderPath::Instanced, false, false, false, false, Mode::Off).stages(),
        [Color]
    );
}

#[test]
fn post_process_consumes_the_scene_after_visibility() {
    use Stage::*;
    let stages = |mode| plan(RenderPath::Grouped, true, false, false, false, mode).stages();
    assert_eq!(stages(Mode::Hdr), [GroupedVisibility, Color, ToneMap]);
    assert_eq!(
        stages(Mode::Bloom),
        [GroupedVisibility, Color, Bloom, ToneMap]
    );
    assert_eq!(stages(Mode::Off), [GroupedVisibility, Color]);
}
