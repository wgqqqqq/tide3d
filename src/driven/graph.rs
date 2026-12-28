//! Precompiled schedules for the perspective renderer. The selected color path determines
//! which producers must run. Cached command buffers are imported resources.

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
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Resource {
    Depth,
    Pyramid,
    Poses,
    Commands,
    Output,
}

fn schedule(path: RenderPath, animated: bool) -> Vec<Stage> {
    let mut graph = RenderGraph::default();
    graph.pass(Stage::Depth, [], Resource::Depth);
    graph.pass(Stage::Pyramid, [Resource::Depth], Resource::Pyramid);
    let visibility = match path {
        RenderPath::Instanced => Stage::InstanceVisibility,
        _ => Stage::GroupedVisibility,
    };
    let depth = (path == RenderPath::HiZ).then_some(Resource::Pyramid);
    graph.pass(visibility, depth, Resource::Commands);
    graph.pass(Stage::Animation, [], Resource::Poses);
    graph.pass(
        Stage::Color,
        [Resource::Commands, Resource::Poses],
        Resource::Output,
    );
    let mut imports = Vec::new();
    if path == RenderPath::Direct {
        imports.push(Resource::Commands);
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
    Depth,
    Pyramid,
    GroupedVisibility,
    InstanceVisibility,
    Animation,
    Color,
}

/// Diagnostics for the last perspective frame. DrawStats counts color calls only.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct FrameGraph {
    stages: &'static [Stage],
    pub path: RenderPath,
    pub crowd_draws: usize,
    pub crowd_actors: usize,
    pub depth_draws: usize,
    pub depth_triangles: u64,
    pub pyramid_dispatches: u32,
}

impl FrameGraph {
    pub fn stages(&self) -> &'static [Stage] {
        self.stages
    }

    pub(super) fn compile(path: RenderPath, needs_visibility: bool, animated: bool) -> Self {
        // A cache hit imports the same command resource as the direct path.
        // Keep the actual draw path in diagnostics even when its producer is pruned.
        static PLANS: [OnceLock<Vec<Stage>>; 8] = [const { OnceLock::new() }; 8];
        let producer = if needs_visibility {
            path
        } else {
            RenderPath::Direct
        };
        let stages = PLANS[2 * (producer as usize) + usize::from(animated)]
            .get_or_init(|| schedule(producer, animated));
        Self {
            stages,
            path,
            ..Default::default()
        }
    }
}

#[test]
fn schedule_prunes_depth_and_visibility_on_cache_hits() {
    use Stage::*;
    assert_eq!(
        FrameGraph::compile(RenderPath::HiZ, false, true).stages(),
        [Animation, Color]
    );
    assert_eq!(
        FrameGraph::compile(RenderPath::HiZ, true, true).stages(),
        [Depth, Pyramid, GroupedVisibility, Animation, Color]
    );
    let plan = FrameGraph::compile(RenderPath::HiZ, true, false);
    assert_eq!(plan.stages(), [Depth, Pyramid, GroupedVisibility, Color]);
    let reused = FrameGraph::compile(RenderPath::HiZ, false, false);
    assert_eq!(reused.path, RenderPath::HiZ);
    assert_eq!(reused.stages(), [Color]);
    assert_eq!(
        FrameGraph::compile(RenderPath::Grouped, true, false).stages(),
        [GroupedVisibility, Color]
    );
    assert_eq!(
        FrameGraph::compile(RenderPath::Instanced, true, false).stages(),
        [InstanceVisibility, Color]
    );
    assert_eq!(
        FrameGraph::compile(RenderPath::Instanced, false, false).stages(),
        [Color]
    );
}
