//! Host-driven rendering. The application owns its device, render target, frame
//! clock and submission. Use tide3d-core directly for GPU-free simulation.
#![forbid(unsafe_code)]
/// CPU asset handles, bounded streaming and native background decoding.
pub use tide3d_assets as assets;
#[cfg(feature = "combat")]
pub use tide3d_combat::{combat, encounter, squad};
pub use tide3d_core::{
    Batch, BehaviorGraph, BehaviorUpdate, Geometry, GeometryCache, InstanceHit, InstancesMut,
    MaterialId, Object, ObjectMut, Raycaster, TransformOp, TransformProgram,
};
pub use tide3d_core::{Instance, Mat4, Material, Mesh, NodeId, Quat, Scene, Texture, Vec3, Vertex};
#[cfg(feature = "models")]
pub use tide3d_gltf as gltf;
/// Fixed-step simulation, spatial queries and world partitioning.
pub use tide3d_world as world;
pub use wgpu;
mod game;
pub mod gameplay;
pub mod geometry;
pub mod navigation;
pub mod render_graph;
pub mod render_world;
pub mod scene_state;
pub mod simulation;
pub mod terrain;
pub mod transform_tree;
pub mod visibility;
pub use game::{Game, GameLoop, Step};
pub use terrain::{Terrain, TerrainStats};
pub mod asset_pack;
pub mod driven;
mod environment;
pub mod forge;
pub mod forge_ktx2;
pub mod forge_mesh;
pub use driven::{PostProcess, SyncStats};
pub use environment::{Atmosphere, Environment, EnvironmentCacheStats, WeakEnvironment};
pub mod instance_kernel;
pub mod lighting;
pub use lighting::{
    AmbientLight, Fog, Lighting, PointLight, SpotLight, StandardMaterial, SunLight,
};
#[cfg(feature = "models")]
mod models;
#[cfg(feature = "models")]
pub use models::ModelStats;
#[cfg(feature = "models")]
pub mod crowd;
pub mod mesh;
pub mod meshlets;
mod render;
pub use render::{Camera, Frame, Renderer};
#[cfg(feature = "nsh")]
pub mod nsh;

mod app;
pub use app::{App, AppResult, BatchRenderer, Light, RenderMode, SceneRenderer, Time};
pub use mesh::PerspectiveCamera;

/// Common types for building a scene without importing a GPU backend.
pub mod prelude {
    pub use crate::assets::AssetStream;
    pub use crate::gameplay::{Action, AnimationState, Character, Input, Locomotion, SoundEvents};
    pub use crate::navigation::NavGrid;
    pub use crate::paging::{FloatingOrigin, Regions};
    pub use crate::platform::{GameHost, TouchPhase};
    pub use crate::world::{Cell, Entity, Jobs, Schedule, Shape, Tick, World, WorldPartition};
    pub use crate::{
        AmbientLight, App, AppResult, Environment, Fog, Geometry, Instance, InstanceHit,
        InstancesMut, Light, Lighting, Mat4, MaterialId, NodeId, Object, PerspectiveCamera,
        PointLight, PostProcess, Raycaster, RenderMode, Scene, SceneRenderer, SpotLight,
        StandardMaterial, SunLight, SurfaceSampler, Texture, Time, Vec3,
    };
    pub use crate::{Game, GameLoop, Step};
    pub use crate::{
        Terrain,
        gameplay::{JointPose, Physics, RigidBody, SoundMixer},
    };
    #[cfg(feature = "models")]
    pub use crate::{
        characters::AnimationMixer, crowd::Playback, virtual_geometry::GeometryBudget,
    };
}
pub mod paging;

#[cfg(feature = "models")]
pub mod characters;
pub mod platform;
mod surface_sampler;
pub use surface_sampler::SurfaceSampler;
#[cfg(feature = "models")]
pub mod virtual_geometry;

// Gfxstream on Apple Silicon can miscompile implicit workgroup array
// clears. These mask kernels explicitly clear all words on that path, and
// the parallel prefix scan writes every lane before its first read.
fn mask_options(classify: bool) -> wgpu::PipelineCompilationOptions<'static> {
    if cfg!(target_os = "android") && option_env!("TIDE_ANDROID_EMULATOR") == Some("1") {
        wgpu::PipelineCompilationOptions {
            constants: if classify {
                &[("explicit_mask_clear", 1.)]
            } else {
                &[]
            },
            zero_initialize_workgroup_memory: false,
        }
    } else {
        Default::default()
    }
}
