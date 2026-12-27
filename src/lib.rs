//! Host-driven rendering. The application owns its device, render target, frame
//! clock and submission. Use tide3d-core directly for GPU-free simulation.
#![forbid(unsafe_code)]
pub use tide3d_core::{Instance, Mat4, Material, Mesh, NodeId, Quat, Scene, Texture, Vec3, Vertex};
pub use wgpu;
pub mod mesh;
mod render;
pub use render::{Camera, Frame, Renderer};
#[cfg(feature = "nsh")]
pub mod nsh;
