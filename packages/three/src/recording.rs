//! Ordered, accepted mutations of ordinary scene batches. Replay starts on
//! a fresh Bridge so immutable image and environment handles have the same
//! lifetimes. Never keep a strong reference to a live renderer resource.
use super::{Bridge, Instance};

pub(super) enum BatchOp {
    Upload {
        id: u32,
        vertices: Vec<f32>,
        indices: Vec<u32>,
        width: u32,
        height: u32,
        rgba: Vec<u8>,
        map_id: u32,
        flags: u32,
    },
    MipBase(u32, u32, u32, u32, Vec<u8>),
    Packed(u32, Vec<Instance>),
    Edits {
        id: u32,
        previous: u32,
        slot: u32,
        count: usize,
        matrices: Vec<(usize, [f32; 16])>,
        tints: Vec<(Option<usize>, [f32; 3])>,
    },
    Shade(u32, String, Vec<f32>, Vec<f32>, Vec<u8>),
    Pose(u32, Vec<f32>, Vec<f32>),
    Indices(u32, Vec<u32>),
    Environment(u32, u32, Vec<u8>, bool, bool),
    Light(f32, f32),
    RetainEnvironment(u32),
    BindEnvironment(u32),
    ReleaseEnvironment(u32),
    ClearEnvironment,
    Remove(u32),
    Clear,
}

// A partial tape must fail even if a missing resource happens to be off camera.
pub(super) fn unsupported(operation: &'static str) {
    crate::tape::record(|| crate::tape::Op::Unsupported(operation));
}

impl BatchOp {
    pub(super) fn apply(&self, bridge: &mut Bridge) -> Result<(), String> {
        match self {
            Self::Upload {
                id,
                vertices,
                indices,
                width,
                height,
                rgba,
                map_id,
                flags,
            } => {
                bridge.upload_sampled(
                    *id,
                    vertices,
                    indices.clone(),
                    *width,
                    *height,
                    rgba.clone(),
                    *map_id,
                    *flags,
                )?;
            }
            Self::MipBase(id, width, height, flags, bytes) => {
                bridge.mip_base(*id, *width, *height, *flags, bytes)?;
            }
            Self::Packed(id, rows) => {
                bridge.scratch.clone_from(rows);
                bridge.sync_packed(*id)?;
            }
            Self::Edits {
                id,
                previous,
                slot,
                count,
                matrices,
                tints,
            } => {
                bridge.sync_draw_edits(*id, *previous, *slot, *count, matrices, tints)?;
            }
            Self::Shade(id, program, rest, uniforms, pixels) => {
                bridge.shade(*id, program, rest, uniforms, pixels)?;
            }
            Self::Pose(id, rest, bones) => bridge.pose(*id, rest, bones)?,
            Self::Indices(id, indices) => bridge.update_indices(*id, indices)?,
            Self::Environment(w, h, pixels, srgb, flip_y) => {
                bridge.environment_image(*w, *h, pixels, *srgb, *flip_y)?;
            }
            Self::Light(intensity, rotation) => bridge.environment_light(*intensity, *rotation)?,
            Self::RetainEnvironment(expected) => {
                let id = bridge.environment_retain()?;
                if id != *expected {
                    return Err(format!("Expected environment {expected}, got {id}"));
                }
            }
            Self::BindEnvironment(id) => {
                if !bridge.environment_bind(*id) {
                    return Err(format!("Missing recorded environment {id}"));
                }
            }
            Self::ReleaseEnvironment(id) => bridge.environment_release(*id),
            Self::ClearEnvironment => bridge.clear_environment(),
            Self::Remove(id) => bridge.remove(*id),
            Self::Clear => bridge.clear(),
        }
        Ok(())
    }
}

#[cfg(test)]
#[test]
fn unsupported_mutation_rejects_an_otherwise_complete_frame() {
    use crate::tape;

    tape::batch(|| panic!("inactive recorder must not allocate batch payloads"));
    let mut recorder = tape::Recorder::start().unwrap();
    unsupported("sync_source");
    tape::camera(&[], &[], 0);
    assert!(recorder.finish_frame().unwrap_err().contains("sync_source"));
    tape::batch(|| BatchOp::Remove(1));
    tape::camera(&[], &[], 0);
    recorder.finish_frame().unwrap();
}
