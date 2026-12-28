//! Host-driven rendering. The application owns its device, render target, frame
//! clock and submission. Use tide3d-core directly for GPU-free simulation.
#![forbid(unsafe_code)]
pub use tide3d_core::{
    Batch, Geometry, GeometryCache, InstanceHit, InstancesMut, MaterialId, Object, ObjectMut,
    Raycaster,
};
pub use tide3d_core::{Instance, Mat4, Material, Mesh, NodeId, Quat, Scene, Texture, Vec3, Vertex};
pub use wgpu;
pub mod driven;
pub use driven::SyncStats;
pub mod lighting;
pub use lighting::{AmbientLight, Lighting, PointLight, StandardMaterial, SunLight};
#[cfg(feature = "models")]
mod models;
#[cfg(feature = "models")]
pub use models::ModelStats;
pub mod mesh;
mod render;
pub use render::{Camera, Frame, Renderer};
#[cfg(feature = "nsh")]
pub mod nsh;

mod app;
pub use app::{App, AppResult, Light, SceneRenderer, Time};
pub use mesh::PerspectiveCamera;

/// Common types for building a scene without importing a GPU backend.
pub mod prelude {
    pub use crate::{
        AmbientLight, App, AppResult, Geometry, Instance, InstanceHit, InstancesMut, Light,
        Lighting, Mat4, MaterialId, NodeId, Object, PerspectiveCamera, PointLight, Raycaster,
        Scene, SceneRenderer, StandardMaterial, SunLight, Texture, Time, Vec3,
    };
}
