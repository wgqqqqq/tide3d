//! Host-driven rendering. The application owns its device, render target, frame
//! clock and submission. Use tide3d-core directly for GPU-free simulation.
#![forbid(unsafe_code)]
pub use tide3d_core::{Instance, Mat4, NodeId, Quat, Scene, Vec3};
pub use wgpu;
mod render;
pub use render::{Camera, Frame, Renderer};
#[cfg(feature = "nsh")]
pub mod nsh;
