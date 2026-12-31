//! A synchronous pass chain may contain one offscreen camera followed by
//! independent shader passes. Camera uniforms, visibility and instance
//! buffers are mutable. Expose the scene mutably only after publishing its
//! previous commands, including when an upload precedes the next camera.
use super::Bridge;
use crate::targets::Targets;
use tide3d::wgpu::CommandEncoder;

pub(super) struct Commands {
    scene: Bridge,
    // When false, publish a completed camera immediately while the CPU
    // prepares its dependent shader passes. They can still share an encoder.
    pub(super) defer_camera: bool,
    pub(super) pending: Option<CommandEncoder>,
}

impl Commands {
    pub(super) fn new(scene: Bridge) -> Self {
        Self {
            scene,
            defer_camera: true,
            pending: None,
        }
    }

    pub(super) fn read(&self) -> &Bridge {
        &self.scene
    }

    pub(super) fn edit(&mut self) -> &mut Bridge {
        self.flush();
        &mut self.scene
    }

    pub(super) fn flush(&mut self) {
        if let Some(encoder) = self.pending.take() {
            self.scene.queue.submit([encoder.finish()]);
            #[cfg(feature = "frame-tape")]
            crate::tape::flush();
        }
    }

    pub(super) fn camera(
        &mut self,
        targets: &Targets,
        grouped: bool,
        id: u32,
        view: &[f32],
        palette: &[f32],
    ) -> Result<(), String> {
        // Only publish an encoder after successful validation and recording.
        // Failed camera work must not be submitted on a later scope exit.
        let scene = self.edit();
        let mut encoder = scene.device.create_command_encoder(&Default::default());
        targets.encode_scene(scene, &mut encoder, id, view, palette)?;
        self.pending = Some(encoder);
        // No CPU fence: ordered submissions to the same queue preserve the
        // camera-to-filter dependency. Record the boundary for tape replay.
        if !grouped || !self.defer_camera {
            self.flush();
        }
        Ok(())
    }
}
