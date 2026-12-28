//! Host-driven rendering. The application owns its device, render target, frame
//! clock and submission. Use tide3d-core directly for GPU-free simulation.
#![forbid(unsafe_code)]
pub use tide3d_core::{Batch, Geometry, GeometryCache, Object, ObjectMut};
pub use tide3d_core::{Instance, Mat4, Material, Mesh, NodeId, Quat, Scene, Texture, Vec3, Vertex};
pub use wgpu;
pub mod driven;
pub mod mesh;
mod render;
pub use render::{Camera, Frame, Renderer};
#[cfg(feature = "nsh")]
pub mod nsh;

mod app;
pub use app::{App, AppResult, SceneRenderer, Time};
pub use mesh::PerspectiveCamera;

/// Common types for building a scene without importing a GPU backend.
pub mod prelude {
    pub use crate::{
        App, AppResult, Geometry, NodeId, Object, PerspectiveCamera, Scene, SceneRenderer, Time,
        Vec3,
    };
}
