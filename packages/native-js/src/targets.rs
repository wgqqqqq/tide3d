//! The JS renderer and the host share one device. Offscreen passes are encoded in
//! script order. Only the final presentation needs the window's borrowed Frame.
#[path = "targets_compact.rs"]
mod compact;
#[path = "targets_patch.rs"]
mod patch;
#[path = "targets_prepare.rs"]
mod prepare;
use super::{Host, Stats};
use crate::bridge_profile::Draw as Func;
use rquickjs::{Ctx, Exception, Object, TypedArray};
use std::{cell::RefCell, collections::HashMap, rc::Rc};
use tide3d::{Frame, wgpu};
use tide3d_three::Targets;

// Only GFXStream needs the extra wait before every submission. Scope the
// callback to the current draw (including replay) on the JS host thread.
#[cfg(target_os = "android")]
thread_local! {
    static STAGE: RefCell<Option<Rc<dyn Fn()>>> = const {RefCell::new(None)};
}
#[cfg(target_os = "android")]
pub fn with_offscreen_stage<T>(stage: impl Fn() + 'static, draw: impl FnOnce() -> T) -> T {
    struct Restore(Option<Rc<dyn Fn()>>);
    impl Drop for Restore {
        fn drop(&mut self) {
            STAGE.set(self.0.take());
        }
    }
    let _restore = Restore(STAGE.replace(Some(Rc::new(stage))));
    draw()
}
fn stage() {
    #[cfg(target_os = "android")]
    STAGE.with_borrow(|stage| {
        if let Some(stage) = stage {
            stage();
        }
    });
}

struct Program {
    vertex: String,
    fragment: String,
    params: Vec<u32>,
}
pub(super) struct Passes {
    device: wgpu::Device,
    queue: wgpu::Queue,
    targets: Targets,
    target_palette: tide3d_three::materials::CameraPalette,
    compact: compact::Compact,
    offscreen: Option<wgpu::CommandEncoder>,
    canvas_programs: HashMap<u32, Program>,
    format: wgpu::TextureFormat,
    presentation: Option<(Vec<u32>, Vec<f32>)>,
    releases: Vec<u32>,
    draws: usize,
    instances: usize,
}
impl Passes {
    #[cfg(feature = "frame-tape")]
    pub(super) fn pass_stats(&self) -> [u64; 5] {
        self.targets.pass_stats()
    }

    pub(super) fn new(device: &wgpu::Device, queue: &wgpu::Queue) -> Self {
        Self {
            device: device.clone(),
            queue: queue.clone(),
            targets: Targets::default(),
            target_palette: Default::default(),
            compact: compact::Compact::default(),
            offscreen: None,
            canvas_programs: HashMap::new(),
            format: wgpu::TextureFormat::Rgba8Unorm,
            presentation: None,
            releases: Vec::new(),
            draws: 0,
            instances: 0,
        }
    }
    pub(super) fn clear(&mut self) {
        let format = self.format;
        *self = Self::new(&self.device, &self.queue);
        self.format = format;
    }
    pub(super) fn format(&self) -> wgpu::TextureFormat {
        self.format
    }
    pub(super) fn set_format(&mut self, format: wgpu::TextureFormat) -> Result<(), String> {
        if self.format != format {
            for p in self.canvas_programs.values() {
                self.targets
                    .program(&self.device, format, &p.vertex, &p.fragment, &p.params)?;
            }
            self.format = format;
        }
        Ok(())
    }
    fn program(&mut self, vertex: String, fragment: String, params: &[u32]) -> Result<(), String> {
        self.targets
            .program(&self.device, self.format, &vertex, &fragment, params)?;
        if params[1] == 0 {
            self.canvas_programs.insert(
                params[0],
                Program {
                    vertex,
                    fragment,
                    params: params.to_vec(),
                },
            );
        }
        Ok(())
    }
    fn subtract_presentation(&mut self) -> Result<(), String> {
        if let Some((commands, _)) = &self.presentation {
            let (draws, instances) = self.targets.count(commands)?;
            self.draws -= draws;
            self.instances -= instances;
        }
        Ok(())
    }
    fn submit(&mut self, id: u32, commands: &[u32], data: &[f32]) -> Result<(), String> {
        let (draws, instances) = self.targets.count(commands)?;
        if id == 0 {
            let (cmd, values) = self.presentation.get_or_insert_with(Default::default);
            cmd.clear();
            cmd.extend_from_slice(commands);
            values.clear();
            values.extend_from_slice(data);
        } else {
            let encoder = self
                .offscreen
                .get_or_insert_with(|| self.device.create_command_encoder(&Default::default()));
            self.targets.encode_offscreen(
                &self.device,
                &self.queue,
                encoder,
                id,
                commands,
                data,
            )?;
        }
        self.draws += draws;
        self.instances = self
            .instances
            .checked_add(instances)
            .ok_or("Too many instances")?;
        Ok(())
    }
    pub(super) fn flush_offscreen(&mut self) {
        if let Some(encoder) = self.offscreen.take() {
            stage();
            self.queue.submit([encoder.finish()]);
        }
    }
    fn release(&mut self, id: u32) {
        self.target_palette.release(id);
        self.compact.release(id);
        self.targets.release(id);
        self.canvas_programs.remove(&id);
    }
    pub(super) fn use_scene(&mut self) {
        self.presentation = None;
    }
    pub(super) fn present(&mut self, frame: Frame<'_>, uploads: usize) -> Result<Stats, String> {
        let (commands, values) = self
            .presentation
            .as_ref()
            .ok_or("Missing final presentation")?;
        self.targets.draw(frame, 0, commands, values)?;
        // A scene may dispose the render target immediately after submitting
        // the screen pass. Delay release until the host records the pass.
        if !self.releases.is_empty() {
            for id in std::mem::take(&mut self.releases) {
                self.release(id)
            }
            self.presentation = None;
        }
        Ok(Stats {
            path: "ShaderPass".into(),
            draws: std::mem::take(&mut self.draws),
            instances: std::mem::take(&mut self.instances),
            uploads,
            ..Stats::default()
        })
    }
    pub(super) fn has_presentation(&self) -> bool {
        self.presentation.is_some()
    }
    pub(super) fn add_offscreen(&mut self, stats: &mut Stats) {
        stats.draws += std::mem::take(&mut self.draws);
        stats.instances += std::mem::take(&mut self.instances);
    }
}
pub(super) fn bind(api: &Object<'_>, host: &Rc<RefCell<Host>>) -> rquickjs::Result<()> {
    prepare::bind(api)?;
    patch::bind(api, host)?;
    let state = host.clone();
    api.set(
        "target_attributes",
        Func::from(
            move |ctx: Ctx, id: u32, count: u32, widths: Vec<u32>, arrays: Vec<TypedArray<u8>>| {
                let fail = |s: &str| Exception::throw_message(&ctx, s);
                let columns = arrays
                    .iter()
                    .map(TypedArray::as_bytes)
                    .collect::<Option<Vec<_>>>()
                    .ok_or_else(|| fail("Detached pass attribute"))?;
                let bytes = compact::interleave(count as usize, &widths, &columns).map_err(fail)?;
                let mut host = state.borrow_mut();
                let p = &mut host.passes;
                p.targets
                    .buffer(&p.device, id, &bytes)
                    .map_err(|e| fail(&e))?;
                host.uploads += 1;
                Ok::<_, rquickjs::Error>(())
            },
        ),
    )?;
    // A replay re-encodes all draws in the same place in the command
    // stream. The textures may contain completely different pixels.
    let state = host.clone();
    api.set(
        "target_replay_clip",
        Func::from(move |ctx: Ctx, id: u32, slot: bool| {
            let fail = |s: &str| Exception::throw_message(&ctx, s);
            let mut host = state.try_borrow_mut().map_err(|_| fail("Reentrant draw"))?;
            if host.pending {
                return Err(fail("Filter after final presentation"));
            }
            let compact = std::mem::take(&mut host.passes.compact);
            let result = compact
                .replay_clip((id, slot))
                .map_err(fail)
                .and_then(|(cmd, data)| host.passes.submit(id, cmd, data).map_err(|e| fail(&e)));
            host.passes.compact = compact;
            result.map(|()| true)
        }),
    )?;
    for name in [
        "target_draw_compact",
        "target_draw_clip",
        "target_draw_batch",
    ] {
        let state = host.clone();
        api.set(
            name,
            Func::from(
                move |ctx: Ctx,
                      id: u32,
                      count: u32,
                      edits: TypedArray<u32>,
                      values: TypedArray<f32>,
                      extra: rquickjs::function::Opt<rquickjs::Value>| {
                    let fail = |s: &str| Exception::throw_message(&ctx, s);
                    let batch = if name == "target_draw_batch" {
                        let matrices = extra
                            .0
                            .as_ref()
                            .and_then(|v| v.as_array())
                            .ok_or_else(|| fail("Missing pass matrices"))?;
                        Some(prepare::snapshots(matrices, count as usize)?)
                    } else {
                        None
                    };
                    if edits.as_raw().is_none() || values.as_raw().is_none() {
                        return Err(fail("Detached pass data"));
                    }
                    let mut host = state.borrow_mut();
                    if host.pending {
                        return Err(fail(
                            "Only one final presentation per native frame is supported",
                        ));
                    }
                    let mut compact = std::mem::take(&mut host.passes.compact);
                    let result = if let Some(rows) = &batch {
                        compact.batch(id, count as usize, edits.as_ref(), values.as_ref(), rows)
                    } else if name == "target_draw_clip" {
                        let slot = extra.0.as_ref().and_then(|v| v.as_bool()).unwrap_or(false);
                        compact.clip((id, slot), count as usize, edits.as_ref(), values.as_ref())
                    } else {
                        compact.expand(id, count as usize, edits.as_ref(), values.as_ref())
                    }
                    .map_err(fail)
                    .and_then(|(cmd, data)| {
                        host.passes.submit(id, cmd, data).map_err(|e| fail(&e))
                    });
                    host.passes.compact = compact;
                    result?;
                    host.pending = id == 0;
                    Ok(true)
                },
            ),
        )?;
    }
    let state = host.clone();
    api.set(
        "target_buffer",
        Func::from(move |ctx: Ctx, id: u32, data: TypedArray<u8>| {
            let mut host = state.borrow_mut();
            let p = &mut host.passes;
            p.targets
                .buffer(&p.device, id, data.as_ref())
                .map_err(|e| Exception::throw_message(&ctx, &e))?;
            host.uploads += 1;
            Ok::<_, rquickjs::Error>(())
        }),
    )?;
    let state = host.clone();
    api.set(
        "target_image",
        Func::from(
            move |ctx: Ctx, id: u32, w: u32, h: u32, flags: u32, data: TypedArray<u8>| {
                let mut host = state.borrow_mut();
                let p = &mut host.passes;
                p.targets
                    .image(&p.device, &p.queue, [id, w, h, flags], data.as_ref())
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "target_program",
        Func::from(
            move |ctx: Ctx, vertex: String, fragment: String, params: TypedArray<u32>| {
                state
                    .borrow_mut()
                    .passes
                    .program(vertex, fragment, params.as_ref())
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    {
        fn camera(
            ctx: Ctx,
            state: &RefCell<Host>,
            id: u32,
            view: TypedArray<f32>,
            data: TypedArray<f32>,
            edits: Option<(f64, f64)>,
        ) -> rquickjs::Result<f64> {
            let fail = |s: &str| Exception::throw_message(&ctx, s);
            if view.as_raw().is_none() || data.as_raw().is_none() {
                return Err(fail("Detached camera data"));
            }
            let mut host = state.try_borrow_mut().map_err(|_| fail("Reentrant draw"))?;
            if host.pending {
                return Err(fail("Camera pass after final presentation"));
            }
            let Host { bridge, passes, .. } = &mut *host;
            passes.flush_offscreen();
            let mut draw = |palette: &[f32]| {
                stage();
                passes.targets.scene(bridge, id, view.as_ref(), palette)
            };
            let revision = match edits {
                Some((base, count)) => {
                    passes
                        .target_palette
                        .submit(id, base, count, data.as_ref(), draw)
                }
                None => draw(data.as_ref()).map(|()| 1.),
            }
            .map_err(|e| fail(&e))?;
            if revision != 0. {
                passes.draws += bridge.draws();
                passes.instances += bridge.instances();
            }
            Ok(revision)
        }
        let state = host.clone();
        api.set(
            "target_scene",
            Func::from(
                move |ctx: Ctx, id: u32, view: TypedArray<f32>, palette: TypedArray<f32>| {
                    camera(ctx, &state, id, view, palette, None).map(|_| true)
                },
            ),
        )?;
        let state = host.clone();
        api.set(
            "target_scene_materials",
            Func::from(
                move |ctx: Ctx,
                      id: u32,
                      view: TypedArray<f32>,
                      base: f64,
                      count: f64,
                      data: TypedArray<f32>| {
                    camera(ctx, &state, id, view, data, Some((base, count)))
                },
            ),
        )?;
    }
    let state = host.clone();
    api.set(
        "target_layer",
        Func::from(
            move |ctx: Ctx, id: u32, commands: TypedArray<u32>, values: TypedArray<f32>| {
                let mut host = state.borrow_mut();
                if host.pending {
                    return Err(Exception::throw_message(
                        &ctx,
                        "Shader layer after final presentation",
                    ));
                }
                let Host { passes, bridge, .. } = &mut *host;
                passes
                    .targets
                    .stage_layer(
                        bridge,
                        passes.format,
                        id,
                        commands.as_ref(),
                        values.as_ref(),
                    )
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "target_draw",
        Func::from(
            move |ctx: Ctx,
                  id: u32,
                  _w: u32,
                  _h: u32,
                  commands: TypedArray<u32>,
                  data: TypedArray<f32>,
                  append: rquickjs::function::Opt<bool>| {
                let mut host = state.borrow_mut();
                // A screen composition may extend the exact pending stream.
                // Retain the prefix validation and reject unrelated replacements.
                let extending = append.0 == Some(true)
                    && id == 0
                    && host
                        .passes
                        .presentation
                        .as_ref()
                        .is_some_and(|(old, values)| {
                            let new_commands: &[u32] = commands.as_ref();
                            let new_values: &[f32] = data.as_ref();
                            new_commands.starts_with(old) && new_values.starts_with(values)
                        });
                if host.pending && !extending {
                    return Err(Exception::throw_message(
                        &ctx,
                        "Only one final presentation per native frame is supported",
                    ));
                }
                if extending && host.pending {
                    host.passes
                        .subtract_presentation()
                        .map_err(|e| Exception::throw_message(&ctx, &e))?;
                }
                host.passes
                    .submit(id, commands.as_ref(), data.as_ref())
                    .map_err(|e| Exception::throw_message(&ctx, &e))?;
                // An explicit clear is a replaceable presentation until a
                // real draw follows. A shader pass itself remains final.
                host.pending = id == 0 && !commands.is_empty();
                Ok(true)
            },
        ),
    )?;
    let state = host.clone();
    api.set(
        "target_release",
        Func::from(move |id: u32| {
            let mut host = state.borrow_mut();
            if host.pending && host.passes.has_presentation() {
                host.passes.releases.push(id);
            } else {
                host.passes.release(id);
            }
        }),
    )
}
