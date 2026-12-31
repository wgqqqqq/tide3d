//! Opt-in, process-local recording of the inputs to a single renderer.
//! One active capture per thread. No GPU handles, JS objects or pixels are
//! consumed by the player. Each command owns its data at submission time.
use super::{Bridge, Targets, recording::BatchOp};
use std::cell::RefCell;
use tide3d::{Frame, wgpu};

pub(super) enum Op {
    Batch(BatchOp),
    Buffer(u32, Vec<u8>),
    Image([u32; 4], Vec<u8>),
    Patch([u32; 4], Vec<u8>),
    Program(String, String, Vec<u32>),
    Release(u32),
    #[cfg(any(target_arch = "wasm32", test))]
    Flush,
    Camera(u32, Vec<f32>, Vec<f32>),
    Pass(u32, Vec<u32>, Vec<f32>),
    Unsupported(&'static str),
}

#[derive(Default)]
struct FrameData {
    ops: Vec<Op>,
    // Web appends the final unflushed camera and shader chain to the canvas encoder.
    // Native owns separate offscreen and presentation submissions.
    #[cfg(any(target_arch = "wasm32", test))]
    canvas_start: usize,
    camera: u32,
    triangles: u64,
}

thread_local! {
    static CURRENT: RefCell<Option<FrameData>> = const { RefCell::new(None) };
}

pub(super) fn record(make: impl FnOnce() -> Op) {
    CURRENT.with_borrow_mut(|active| {
        if let Some(frame) = active {
            frame.ops.push(make());
        }
    });
}

#[cfg(any(target_arch = "wasm32", test))]
pub(super) fn flush() {
    CURRENT.with_borrow_mut(|active| {
        if let Some(frame) = active {
            frame.ops.push(Op::Flush);
            frame.canvas_start = frame.ops.len();
        }
    });
}

pub(super) fn batch(make: impl FnOnce() -> BatchOp) {
    record(|| Op::Batch(make()));
}

pub(super) fn target(id: u32) {
    CURRENT.with_borrow_mut(|active| {
        if let Some(frame) = active {
            frame.camera = id;
        }
    });
}

pub(super) fn camera(view: &[f32], palette: &[f32], triangles: u64) {
    CURRENT.with_borrow_mut(|active| {
        if let Some(frame) = active {
            frame.triangles += triangles;
            frame.ops.push(Op::Camera(
                std::mem::take(&mut frame.camera),
                view.to_vec(),
                palette.to_vec(),
            ));
        }
    });
}

/// Recording is local to this thread; dropping the guard aborts an incomplete take.
pub struct Recorder {
    frames: Vec<FrameData>,
    local: std::marker::PhantomData<std::rc::Rc<()>>,
}
impl Drop for Recorder {
    fn drop(&mut self) {
        CURRENT.set(None);
    }
}
impl Recorder {
    pub fn start() -> Result<Self, String> {
        CURRENT.with_borrow_mut(|active| {
            if active.is_some() {
                return Err("Nested frame recording".into());
            }
            *active = Some(FrameData::default());
            Ok(Self {
                frames: Vec::new(),
                local: Default::default(),
            })
        })
    }

    pub fn finish_frame(&mut self) -> Result<(), String> {
        let data = CURRENT
            .replace(Some(FrameData::default()))
            .ok_or("No active capture")?;
        let mut screens = 0;
        for op in &data.ops {
            if screens != 0 && matches!(op, Op::Camera(..) | Op::Pass(..)) {
                return Err("Unexpected draw after presentation".into());
            }
            match op {
                Op::Camera(0, ..) | Op::Pass(0, ..) => screens += 1,
                Op::Unsupported(msg) => {
                    return Err(format!("Unsupported frame tape operation: {msg}"));
                }
                _ => {}
            }
        }
        if screens != 1 {
            return Err("Expected exactly one final draw per frame".into());
        }
        self.frames.push(data);
        Ok(())
    }

    pub fn prepare(mut self, device: &wgpu::Device, queue: &wgpu::Queue) -> Player {
        Player {
            bridge: Bridge::new(device, queue),
            targets: Targets::default(),
            totals: Vec::with_capacity(self.frames.len() * 2),
            frames: std::mem::take(&mut self.frames),
        }
    }
}

pub struct Player {
    frames: Vec<FrameData>,
    totals: Vec<f64>,
    bridge: Bridge,
    targets: Targets,
}

#[derive(Default)]
pub struct Counts {
    pub draws: usize,
    pub instances: usize,
    camera_triangles: u64,
    shader_vertices: u64,
    passes: usize,
}

// Ordered texture copies use the very same encoder as the surrounding passes.
fn pass_encoder<'a>(
    on_canvas: bool,
    device: &wgpu::Device,
    canvas: &'a mut wgpu::CommandEncoder,
    offscreen: &'a mut Option<wgpu::CommandEncoder>,
) -> &'a mut wgpu::CommandEncoder {
    if on_canvas {
        canvas
    } else {
        offscreen.get_or_insert_with(|| device.create_command_encoder(&Default::default()))
    }
}

impl Player {
    /// Pairs of pass count and input triangles, from actual replay. Export
    /// once after draining, without calling JS in the middle of a frame.
    pub fn totals(&self) -> &[f64] {
        &self.totals
    }

    /// Execute a fresh ordered render, preserving the live host's submission
    /// boundaries. Web records explicit submits, including scope exits.
    pub fn draw(&mut self, frame: Frame<'_>) -> Result<Counts, String> {
        let data = self
            .frames
            .get(self.totals.len() / 2)
            .ok_or("Frame tape exhausted")?;
        let mut counts = Counts::default();
        let mut offscreen: Option<wgpu::CommandEncoder> = None;
        let Frame {
            device,
            queue,
            target,
            format,
            size,
            encoder,
        } = frame;
        let flush = |pending: &mut Option<wgpu::CommandEncoder>| {
            if let Some(cmd) = pending.take() {
                queue.submit([cmd.finish()]);
            }
        };
        #[cfg(target_arch = "wasm32")]
        let canvas_start = data.canvas_start;
        #[cfg(not(target_arch = "wasm32"))]
        let canvas_start = data.ops.len();
        for (index, op) in data.ops.iter().enumerate() {
            match op {
                Op::Batch(action) => action.apply(&mut self.bridge)?,
                #[cfg(any(target_arch = "wasm32", test))]
                Op::Flush => flush(&mut offscreen),
                Op::Release(id) => self.targets.release(*id),
                Op::Buffer(id, bytes) => self.targets.buffer(device, *id, bytes)?,
                Op::Image(meta, bytes) => self.targets.image(device, queue, *meta, bytes)?,
                Op::Patch(meta, bytes) => {
                    let enc = pass_encoder(index >= canvas_start, device, encoder, &mut offscreen);
                    self.targets.patch_image(device, enc, *meta, bytes)?;
                }
                Op::Program(v, f, params) => self.targets.program(device, format, v, f, params)?,
                Op::Camera(id, view, palette) => {
                    flush(&mut offscreen);
                    if *id == 0 {
                        self.bridge.draw(
                            Frame {
                                device,
                                queue,
                                target,
                                format,
                                size,
                                encoder,
                            },
                            view,
                            palette,
                        )?;
                    } else if cfg!(target_arch = "wasm32") {
                        // Explicit flush records select the same camera boundary
                        // as live Web execution, even with an intervening upload.
                        let enc =
                            pass_encoder(index >= canvas_start, device, encoder, &mut offscreen);
                        self.targets
                            .encode_scene(&mut self.bridge, enc, *id, view, palette)?;
                    } else {
                        self.targets.scene(&mut self.bridge, *id, view, palette)?;
                    }
                    counts.camera_triangles += self.bridge.renderer.input_triangles();
                    counts.passes += 1;
                    counts.draws += self.bridge.draws();
                    counts.instances += self.bridge.instances();
                }
                Op::Pass(id, cmd, values) => {
                    let (draws, instances, vertices) = self.targets.workload(cmd)?;
                    counts.shader_vertices += vertices;
                    counts.draws += draws;
                    counts.instances += instances;
                    counts.passes += 1;
                    if *id == 0 {
                        flush(&mut offscreen);
                        self.targets.draw(
                            Frame {
                                device,
                                queue,
                                target,
                                format,
                                size,
                                encoder,
                            },
                            0,
                            cmd,
                            values,
                        )?;
                    } else {
                        let enc =
                            pass_encoder(index >= canvas_start, device, encoder, &mut offscreen);
                        self.targets
                            .encode_offscreen(device, queue, enc, *id, cmd, values)?;
                    }
                }
                Op::Unsupported(msg) => {
                    return Err(format!("Unsupported frame tape operation: {msg}"));
                }
            }
        }
        if offscreen.is_some() || counts.camera_triangles != data.triangles {
            return Err("Frame tape submission or triangle mismatch".into());
        }
        self.totals.extend([
            counts.passes as f64,
            counts.camera_triangles as f64 + counts.shader_vertices as f64 / 3.,
        ]);
        Ok(counts)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_last_unflushed_camera_and_shader_chain_joins_web_presentation() {
        let mut capture = Recorder::start().unwrap();
        let pass = |id| record(|| Op::Pass(id, vec![], vec![]));
        pass(1);
        flush(); // standalone or scope exit
        target(2);
        camera(&[], &[], 1);
        pass(3);
        record(|| Op::Image([4, 1, 1, 0], vec![0; 4]));
        pass(0);
        capture.finish_frame().unwrap();
        assert_eq!(capture.frames[0].canvas_start, 2);
        pass(5);
        flush(); // completion or skipped canvas
        pass(6);
        flush(); // immediate offscreen draw
        pass(0);
        capture.finish_frame().unwrap();
        assert_eq!(capture.frames[1].canvas_start, 4);
        pass(7);
        record(|| Op::Patch([4, 0, 0, 1], vec![255; 4]));
        pass(0);
        capture.finish_frame().unwrap();
        assert_eq!(capture.frames[2].canvas_start, 0);

        target(8);
        camera(&[], &[], 1);
        flush(); // immediate camera or write to shared scene buffers
        batch(|| BatchOp::Remove(3));
        target(9);
        camera(&[], &[], 1);
        pass(10);
        pass(0);
        capture.finish_frame().unwrap();
        assert_eq!(capture.frames[3].canvas_start, 2);

        target(11);
        camera(&[], &[], 1);
        pass(12);
        flush(); // camera and filters before a separate canvas submit
        pass(0);
        capture.finish_frame().unwrap();
        assert_eq!(capture.frames[4].canvas_start, 3);
    }

    #[test]
    fn same_submit_count_can_release_the_camera_or_the_entire_offscreen_chain() {
        let mut capture = Recorder::start().unwrap();
        for early_camera in [true, false] {
            target(1);
            camera(&[], &[], 5);
            if early_camera {
                flush();
            }
            record(|| Op::Pass(2, vec![], vec![]));
            record(|| Op::Patch([3, 0, 0, 1], vec![255; 4]));
            if !early_camera {
                flush();
            }
            record(|| Op::Pass(0, vec![], vec![]));
            capture.finish_frame().unwrap();
        }
        // Both issue one offscreen submit before presentation. Only the
        // early camera keeps the ordered filter and patch on the canvas.
        let early = &capture.frames[0];
        let late = &capture.frames[1];
        assert_eq!(early.canvas_start, 2);
        assert_eq!(late.canvas_start, 4);
        assert!(matches!(
            &early.ops[early.canvas_start..],
            [Op::Pass(2, ..), Op::Patch(..), Op::Pass(0, ..)]
        ));
        assert!(matches!(&late.ops[late.canvas_start..], [Op::Pass(0, ..)]));
        assert_eq!(early.triangles, late.triangles);
    }

    #[test]
    fn ordered_capture_recovers_from_invalid_and_nested_recording() {
        let mut capture = Recorder::start().unwrap();
        assert!(Recorder::start().is_err());
        assert!(capture.finish_frame().is_err());
        target(2);
        camera(&[1.], &[], 9);
        for id in [3, 4, 3, 0] {
            record(|| Op::Pass(id, vec![], vec![]));
        }
        capture.finish_frame().unwrap();
        assert_eq!(capture.frames[0].triangles, 9);
        assert_eq!(capture.frames[0].ops.len(), 5);
        camera(&[], &[], 0);
        camera(&[], &[], 0);
        assert!(capture.finish_frame().is_err());
        camera(&[], &[], 0);
        record(|| Op::Pass(2, vec![], vec![]));
        assert!(capture.finish_frame().is_err());
        drop(capture);
        assert!(Recorder::start().is_ok());
        record(|| unreachable!());
    }
}
