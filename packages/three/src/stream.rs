//! Retained Rust simulations can feed the same instanced drawing path without
//! publishing their per-object state to JavaScript.
#[cfg(not(target_arch = "wasm32"))]
mod adaptive;
mod transforms;

#[cfg(feature = "frame-tape")]
use super::recording::{self, BatchOp};
use super::{Bridge, Instance, Mat4, parent_matrix};

/// A deterministic, already selected view in instance-slot order.
pub trait InstanceSource {
    fn visible_count(&self) -> usize;
    /// Replace the staging vector, whose storage may hold the previous frame.
    fn write_dense(
        &self,
        output: &mut Vec<Instance>,
        color: [u8; 4],
        root: Option<Mat4>,
    ) -> Result<(), String>;
    /// Whether the next planar export was prepared inside the simulation pass.
    fn fused_planar(&self) -> bool {
        false
    }
    /// Reclaim the previous frame's storage after a successful fused upload.
    fn recycle_planar(&self, _rows: &mut Vec<[f32; 4]>) {}
    /// Return false for sources requiring elevation, roll, or non-uniform scale.
    /// Otherwise replace output with [x, z, forward.x, forward.z] for each slot.
    fn write_planar(&self, _output: &mut Vec<[f32; 4]>) -> bool {
        false
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct StreamProfile {
    /// Native CPU wall time. Does not include GPU execution or waiting for completion.
    pub extract_ms: f64,
    pub upload_ms: f64,
    pub kernel_instances: usize,
    pub kernel_dispatches: usize,
    pub kernel_seed_bytes: usize,
    pub kernel_control_bytes: usize,
    pub kernel_report_bytes: usize,
    pub planar_instances: usize,
    pub dense_instances: usize,
    /// Successfully evaluated transform rows and batches, excluding reuses.
    pub transform_instances: usize,
    pub transform_batches: usize,
    pub transform_skips: usize,
    /// Instance payload writes and main buffer allocations from ordinary
    /// matrix/channel sync, bound sources and transform programs. Excludes uniforms.
    pub instance_writes: usize,
    pub instance_allocations: usize,
    pub bytes: usize,
    pub full_batches: usize,
    pub delta_batches: usize,
    pub motion_batches: usize,
    pub parallel_batches: usize,
    pub fused_batches: usize,
    pub probing_batches: usize,
}

impl StreamProfile {
    fn record_writes(&mut self, stats: &tide3d::SyncStats) {
        self.instance_writes = self.instance_writes.saturating_add(stats.writes);
        self.instance_allocations = self.instance_allocations.saturating_add(stats.allocations);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
// Only native hosts pin strategies or time probes. Web defaults to delta.
#[cfg_attr(target_arch = "wasm32", allow(dead_code))]
enum Mode {
    Auto,
    Previous,
    Parallel,
    Dense,
    Planar,
    Full,
    Delta,
    Motion,
}
// Above 32 KiB of dense matrices, compact any eligible planar source.
// Reserve adaptive sampling for large streams where it can amortize trials.
const PLANAR_MIN: usize = 512;
const ADAPTIVE_MIN: usize = 4096;

impl Mode {
    fn from_host() -> Self {
        #[cfg(not(target_arch = "wasm32"))]
        match std::env::var("TIDE_INSTANCE_STREAM").as_deref() {
            Ok("parallel") => return Self::Parallel,
            Ok("r30") => return Self::Previous,
            Ok("dense") => return Self::Dense,
            Ok("planar") => return Self::Planar,
            Ok("motion") => return Self::Motion,
            Ok("delta") => return Self::Delta,
            Ok("full") => return Self::Full,
            _ => (),
        }
        Self::Auto
    }
    fn candidate(self, count: usize, root: Option<Mat4>) -> bool {
        root.is_none()
            && count > 0
            && match self {
                Self::Planar => true,
                Self::Dense => false,
                Self::Auto => count >= PLANAR_MIN,
                _ => count >= ADAPTIVE_MIN,
            }
    }
}

pub(crate) struct Streams {
    mode: Mode,
    transforms: std::collections::HashMap<u32, transforms::Binding>,
    #[cfg(not(target_arch = "wasm32"))]
    policies: std::collections::HashMap<u32, adaptive::Policy>,
    poses: Vec<[f32; 4]>,
    tint_edits: Vec<(usize, [u8; 3])>,
    profile: StreamProfile,
}
impl Streams {
    pub(super) fn new() -> Self {
        Self {
            mode: Mode::from_host(),
            transforms: Default::default(),
            #[cfg(not(target_arch = "wasm32"))]
            policies: Default::default(),
            poses: Vec::new(),
            tint_edits: Vec::new(),
            profile: StreamProfile::default(),
        }
    }
    pub(super) fn remove(&mut self, id: u32) {
        self.transforms.remove(&id);
        #[cfg(not(target_arch = "wasm32"))]
        self.policies.remove(&id);
    }
}
fn layout(slot: u32, parent: &[f32]) -> Result<([u8; 4], Option<Mat4>), String> {
    if slot >= tide3d::lighting::MAX_MATERIALS as u32 {
        return Err("Invalid instance source material slot".into());
    }
    let root = parent_matrix(parent)?;
    if root.is_some_and(|m| !m.is_finite()) {
        return Err("Invalid instance source parent".into());
    }
    Ok(([255, 255, 255, slot as u8], root))
}

impl Bridge {
    pub(super) fn sync_packed(&mut self, id: u32) -> Result<usize, String> {
        let bytes = self.commit_packed(id)?;
        // sync_owned exchanges the scratch vector with the previous snapshot.
        // Only read the newly accepted CPU rows when recording is enabled.
        #[cfg(feature = "frame-tape")]
        crate::tape::batch(|| {
            let rows = self
                .renderer
                .resident_instances(id)
                .expect("accepted CPU batch");
            BatchOp::Packed(id, rows.to_vec())
        });
        Ok(bytes)
    }

    fn commit_packed(&mut self, id: u32) -> Result<usize, String> {
        let stats = self
            .renderer
            .sync_owned(&self.device, &self.queue, id, &mut self.scratch)?;
        self.streams.remove(id);
        self.streams.profile.record_writes(&stats);
        Ok(stats.bytes)
    }

    /// Sync an ordinary mesh batch directly from retained Rust behavior poses
    /// without packing or transferring 64-byte world matrices from JavaScript.
    /// Supply an empty `parent` for identity, or 16 f64 column-major elements.
    /// `colors` may be empty (white), 3 floats (shared tint), or `3 * poses.len()`.
    pub fn sync_poses(
        &mut self,
        id: u32,
        slot: u32,
        parent: &[f64],
        poses: &[u32],
        colors: &[f32],
    ) -> Result<usize, String> {
        if poses.is_empty()
            || slot >= tide3d::lighting::MAX_MATERIALS as u32
            || (!parent.is_empty() && parent.len() != 16)
            || (!colors.is_empty() && colors.len() != 3 && colors.len() != poses.len() * 3)
        {
            return Err("Invalid pose batch layout".into());
        }
        let root: Option<[f64; 16]> = if parent.is_empty() {
            None
        } else {
            let m: [f64; 16] = parent.try_into().unwrap();
            if !m.iter().all(|v| v.is_finite()) {
                return Err("Invalid pose batch parent".into());
            }
            Some(m)
        };
        let uniform = if colors.is_empty() {
            Some([255, 255, 255, slot as u8])
        } else if colors.len() == 3 {
            Some([
                super::srgb(colors[0]),
                super::srgb(colors[1]),
                super::srgb(colors[2]),
                slot as u8,
            ])
        } else {
            None
        };
        let scratch = &mut self.scratch;
        scratch.clear();
        scratch.reserve(poses.len());
        crate::behavior::with_poses(|lookup| {
            let per_row = colors.as_chunks::<3>().0;
            for (i, &handle) in poses.iter().enumerate() {
                let local = lookup.local_matrix(handle).ok_or("Missing behavior pose")?;
                let world = match &root {
                    Some(p) => tide3d::transform_tree::product(p, &local),
                    None => local,
                };
                let color = uniform.unwrap_or_else(|| {
                    let [r, g, b] = per_row[i];
                    [super::srgb(r), super::srgb(g), super::srgb(b), slot as u8]
                });
                scratch.push(Instance {
                    matrix: world.map(|v| v as f32),
                    color,
                });
            }
            Ok::<_, &'static str>(())
        })?;
        self.sync_packed(id)
    }

    /// Replace world transforms in a previously accepted ordinary draw.
    /// The renderer owns the only persistent packed copy. Never read back
    /// GPU buffers or carry tint bytes across layout or material changes.
    pub fn sync_matrix_edits(
        &mut self,
        id: u32,
        slot: u32,
        count: usize,
        edits: &[(usize, [f32; 16])],
    ) -> Result<usize, String> {
        self.sync_draw_edits(id, slot, slot, count, edits, &[])
    }

    /// Apply simultaneous transform, palette and sparse linear tint edits
    /// against the same accepted layout in one renderer submission. A single
    /// tint without an offset replaces the entire batch's shared color.
    pub fn sync_draw_edits(
        &mut self,
        id: u32,
        previous: u32,
        slot: u32,
        count: usize,
        edits: &[(usize, [f32; 16])],
        tints: &[(Option<usize>, [f32; 3])],
    ) -> Result<usize, String> {
        if count == 0
            || (edits.is_empty() && tints.is_empty() && previous == slot)
            || previous as usize >= tide3d::lighting::MAX_MATERIALS
            || slot as usize >= tide3d::lighting::MAX_MATERIALS
        {
            return Err("Mismatched matrix patch base".into());
        }
        // Matrix-only edits already carry the complete set of changed rows.
        // Keep them borrowed even on dense motion. A full copy into scratch
        // would duplicate the entire resident buffer before diffing it again.
        // Large tint updates still use the complete RGB conversion path.
        let patch = if previous == slot
            && (tints.is_empty() || edits.len().max(tints.len()) <= (count / 2).max(1))
            && tints.iter().all(|(at, _)| at.is_some())
        {
            let rgb = &mut self.streams.tint_edits;
            rgb.clear();
            rgb.extend(
                tints
                    .iter()
                    .map(|&(at, c)| (at.unwrap(), c.map(super::srgb))),
            );
            self.renderer
                .patch_instances(&self.queue, id, count, slot as u8, edits, rgb)?
        } else {
            None
        };
        let bytes = if let Some(stats) = patch {
            self.streams.remove(id);
            self.streams.profile.record_writes(&stats);
            stats.bytes
        } else {
            self.replace_draw_edits(id, previous, slot, count, edits, tints)?
        };
        // Record one packet regardless of how it was applied.
        #[cfg(feature = "frame-tape")]
        crate::tape::batch(|| BatchOp::Edits {
            id,
            previous,
            slot,
            count,
            matrices: edits.to_vec(),
            tints: tints.to_vec(),
        });
        Ok(bytes)
    }

    fn replace_draw_edits(
        &mut self,
        id: u32,
        previous: u32,
        slot: u32,
        count: usize,
        edits: &[(usize, [f32; 16])],
        tints: &[(Option<usize>, [f32; 3])],
    ) -> Result<usize, String> {
        let resident = self
            .renderer
            .resident_instances(id)
            .ok_or("Missing matrix patch base")?;
        if resident.len() != count || resident[0].color[3] as u32 != previous {
            return Err("Mismatched matrix patch base".into());
        }
        self.scratch.clear();
        self.scratch.extend_from_slice(resident);
        if previous != slot {
            for row in &mut self.scratch {
                row.color[3] = slot as u8;
            }
        }
        for &(at, rgb) in tints {
            let [r, g, b] = rgb.map(super::srgb);
            let color = [r, g, b, slot as u8];
            if let Some(at) = at {
                self.scratch
                    .get_mut(at)
                    .ok_or("Invalid tint patch offset")?
                    .color = color;
            } else if tints.len() == 1 {
                for row in &mut self.scratch {
                    row.color = color;
                }
            } else {
                return Err("Mixed shared and indexed draw tints".into());
            }
        }
        for &(at, matrix) in edits {
            self.scratch
                .get_mut(at)
                .ok_or("Invalid matrix patch offset")?
                .matrix = matrix;
        }
        self.commit_packed(id)
    }

    pub fn create_kernel(
        &mut self,
        shader: &str,
        groups: u32,
        buffers: [&[u32]; 3],
        report_words: u32,
    ) -> Result<tide3d::instance_kernel::InstanceKernel, String> {
        let kernel = tide3d::instance_kernel::InstanceKernel::new(
            &self.device,
            &self.queue,
            shader,
            groups,
            buffers,
            report_words,
        )?;
        self.streams.profile.kernel_seed_bytes += buffers
            .iter()
            .map(|b| std::mem::size_of_val(*b))
            .sum::<usize>();
        Ok(kernel)
    }
    pub fn kernel_control(&mut self, bytes: usize) {
        self.streams.profile.kernel_control_bytes += bytes;
    }
    pub fn kernel_observation(&mut self, bytes: usize) {
        self.streams.profile.kernel_report_bytes += bytes;
    }
    pub fn run_kernel(
        &mut self,
        kernel: &mut tide3d::instance_kernel::InstanceKernel,
        id: u32,
        slot: u32,
        count: u32,
        steps: u32,
    ) -> Result<usize, String> {
        self.dispatch_kernel(kernel, Some((id, slot, count)), steps)
    }

    pub fn advance_kernel(
        &mut self,
        kernel: &mut tide3d::instance_kernel::InstanceKernel,
        steps: u32,
    ) -> Result<usize, String> {
        self.dispatch_kernel(kernel, None, steps)
    }

    fn dispatch_kernel(
        &mut self,
        kernel: &mut tide3d::instance_kernel::InstanceKernel,
        view: Option<(u32, u32, u32)>,
        steps: u32,
    ) -> Result<usize, String> {
        if steps > 120 {
            return Err("At most 120 fixed steps per dispatch".into());
        }
        #[cfg(not(target_arch = "wasm32"))]
        let start = std::time::Instant::now();
        let config = match view {
            None => kernel.advance(steps)?,
            Some((_, _, 0)) => kernel.compute(steps)?,
            Some((id, slot, count)) => {
                if !kernel.writes_instances() {
                    return Err("A bound kernel must write instance output at binding 3".into());
                }
                let output = self.renderer.resident_output_with_slot(
                    &self.device,
                    &self.queue,
                    id,
                    count as usize,
                    slot,
                )?;
                self.streams.remove(id);
                kernel.dispatch(&output, steps, slot, count)?
            }
        };
        #[cfg(feature = "frame-tape")]
        recording::unsupported("dispatch_kernel");
        let profile = &mut self.streams.profile;
        profile.kernel_instances += view.map_or(0, |(_, _, count)| count as usize);
        profile.kernel_dispatches += 1;
        profile.kernel_control_bytes += config;
        #[cfg(not(target_arch = "wasm32"))]
        {
            profile.upload_ms += start.elapsed().as_secs_f64() * 1000.;
        }
        Ok(config)
    }

    /// Upload immutable GPU motion seeds once per mesh allocation.
    pub fn sync_autonomous(
        &mut self,
        id: u32,
        slot: u32,
        bounds: &[f32],
        values: &[f32],
    ) -> Result<usize, String> {
        let bounds = bounds.try_into().map_err(|_| "Expected four flow bounds")?;
        let (rows, rest) = values.as_chunks::<4>();
        if !rest.is_empty() || rows.is_empty() {
            return Err("Expected nonempty [x,z,vx,vz] rows".into());
        }
        let stats =
            self.renderer
                .sync_planar_flow(&self.device, &self.queue, id, rows, bounds, slot)?;
        #[cfg(feature = "frame-tape")]
        recording::unsupported("sync_autonomous");
        self.streams.remove(id);
        self.streams.profile.bytes += stats.bytes;
        Ok(stats.bytes)
    }

    /// Absolute ticks allow rebind, paused rendering, and multiple views.
    pub fn seek_autonomous(&mut self, id: u32, tick: u32) -> Result<usize, String> {
        let stats = self.renderer.seek_planar_flow(&self.queue, id, tick)?;
        #[cfg(feature = "frame-tape")]
        recording::unsupported("seek_autonomous");
        self.streams.profile.bytes += stats.bytes;
        Ok(stats.bytes)
    }

    pub fn take_stream_profile(&mut self) -> StreamProfile {
        std::mem::take(&mut self.streams.profile)
    }

    pub fn planar_dispatches(&self) -> u32 {
        self.renderer.frame_graph().planar_dispatches
    }

    pub fn view_bytes(&self) -> usize {
        self.renderer.frame_graph().view_bytes
    }

    pub fn planar_classified(&self) -> usize {
        self.renderer.frame_graph().planar_classified
    }

    /// Dense sources transfer full transforms. Planar sources may instead
    /// upload compact poses and reconstruct transforms on the GPU.
    pub fn sync_source(
        &mut self,
        id: u32,
        slot: u32,
        parent: &[f32],
        source: &impl InstanceSource,
    ) -> Result<usize, String> {
        let (color, root) = layout(slot, parent)?;
        let n = source.visible_count();
        let streams = &mut self.streams;
        #[cfg(not(target_arch = "wasm32"))]
        let start = std::time::Instant::now();
        let candidate =
            streams.mode.candidate(n, root) && self.renderer.supports_planar(&self.device, n);
        let fused = candidate && source.fused_planar();
        let planar = candidate && source.write_planar(&mut streams.poses);
        if !planar {
            source.write_dense(&mut self.scratch, color, root)?;
        }
        let written = if planar {
            streams.poses.len()
        } else {
            self.scratch.len()
        };
        if written != n {
            return Err("Instance source count drifted".into());
        }
        #[cfg(not(target_arch = "wasm32"))]
        let extracted = std::time::Instant::now();
        #[cfg(not(target_arch = "wasm32"))]
        let mut policy =
            (planar && n >= ADAPTIVE_MIN && matches!(streams.mode, Mode::Auto | Mode::Previous))
                .then(|| {
                    streams
                        .policies
                        .entry(id)
                        .or_insert_with(|| adaptive::Policy::new(streams.mode == Mode::Previous))
                });
        #[cfg(not(target_arch = "wasm32"))]
        let (mode, probing) = policy
            .as_mut()
            .map_or((streams.mode, false), |p| p.select(n));
        // Web hosts have no native timing source. Keep deterministic delta encoding.
        #[cfg(target_arch = "wasm32")]
        let (mode, probing) = (Mode::Delta, false);
        let stats = if planar {
            let renderer = &mut self.renderer;
            let poses = &mut streams.poses;
            match mode {
                Mode::Parallel => renderer.sync_planar_parallel_owned(
                    &self.device,
                    &self.queue,
                    id,
                    poses,
                    slot,
                )?,
                Mode::Full => {
                    renderer.sync_planar_full_owned(&self.device, &self.queue, id, poses, slot)?
                }
                Mode::Motion => {
                    renderer.sync_planar_motion_owned(&self.device, &self.queue, id, poses, slot)?
                }
                _ => {
                    renderer.sync_planar_delta_owned(&self.device, &self.queue, id, poses, slot)?
                }
            }
        } else {
            self.renderer
                .sync_dense(&self.device, &self.queue, id, &mut self.scratch)?
        };
        #[cfg(feature = "frame-tape")]
        recording::unsupported("sync_source");
        streams.transforms.remove(&id);
        if fused && planar {
            source.recycle_planar(&mut streams.poses);
        }
        let profile = &mut streams.profile;
        profile.record_writes(&stats);
        #[cfg(not(target_arch = "wasm32"))]
        {
            profile.extract_ms += extracted.duration_since(start).as_secs_f64() * 1000.;
            // A stationary or material-only frame tells us nothing about
            // the speed of encoding motion. A perfect prediction does.
            if let Some(policy) = policy
                && (stats.bytes != 0
                    || (mode == Mode::Motion && self.renderer.planar_prediction_pending(id)))
            {
                policy.record(extracted.elapsed().as_nanos() as u64, stats.bytes);
            }
            profile.upload_ms += extracted.elapsed().as_secs_f64() * 1000.;
        }
        if planar {
            profile.fused_batches += usize::from(fused);
            profile.probing_batches += usize::from(probing);
            match mode {
                Mode::Parallel => profile.parallel_batches += 1,
                Mode::Full => profile.full_batches += 1,
                Mode::Motion => profile.motion_batches += 1,
                _ => profile.delta_batches += 1,
            }
            profile.planar_instances = profile.planar_instances.saturating_add(n);
        } else {
            profile.dense_instances = profile.dense_instances.saturating_add(n);
        }
        profile.bytes = profile.bytes.saturating_add(stats.bytes);
        Ok(stats.bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires a wgpu adapter"]
    #[cfg(not(target_arch = "wasm32"))]
    fn resident_draw_edits_match_a_full_sync() -> Result<(), Box<dyn std::error::Error>> {
        use tide3d::wgpu;
        let adapter =
            pollster::block_on(wgpu::Instance::default().request_adapter(&Default::default()))?;
        let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
        let mut bridge = Bridge::new(&device, &queue);
        let vertices = [[0., 0.], [1., 0.], [0., 1.]].map(|[x, y]| [x, y, 0., 0., 0., 1., x, y]);
        bridge.upload(7, vertices.as_flattened(), vec![0, 1, 2], 0, 0, vec![], 0)?;
        let mut matrices = [Mat4::IDENTITY.to_cols_array(); 4];
        let mut colors = [[1., 0., 0.]; 4];
        bridge.sync(7, 2, &[], matrices.as_flattened(), colors.as_flattened())?;
        colors[0] = [0.1, 0.2, 0.3];
        matrices[2][12] = 5.;
        bridge.sync_draw_edits(7, 2, 6, 4, &[(2, matrices[2])], &[(Some(0), colors[0])])?;
        assert_eq!(
            bridge.sync(7, 6, &[], matrices.as_flattened(), colors.as_flattened())?,
            0
        );
        assert!(bridge.sync_draw_edits(7, 2, 5, 4, &[], &[]).is_err());
        assert!(
            bridge
                .sync_draw_edits(7, 6, 5, 4, &[], &[(Some(4), colors[0])])
                .is_err()
        );
        bridge.sync_draw_edits(7, 6, 5, 4, &[], &[])?;
        assert_eq!(
            bridge.sync(7, 5, &[], matrices.as_flattened(), colors.as_flattened())?,
            0
        );
        colors.fill([0.7, 0.3, 0.2]);
        bridge.sync_draw_edits(7, 5, 5, 4, &[], &[(None, colors[0])])?;
        assert_eq!(
            bridge.sync(7, 5, &[], matrices.as_flattened(), colors.as_flattened())?,
            0
        );
        // The previous implementation staged all 4096 records and swapped
        // snapshots. A sparse update must leave both allocations untouched.
        const N: usize = 4096;
        let mut rows = vec![Mat4::IDENTITY.to_cols_array(); N];
        let mut colors = vec![[1., 1., 1.]; N];
        bridge.sync(7, 5, &[], rows.as_flattened(), colors.as_flattened())?;
        let base = bridge.renderer.resident_instances(7).unwrap().as_ptr();
        bridge.scratch = Vec::new();
        bridge.take_stream_profile();
        rows[0][12] = -7.;
        rows[N - 1][13] = 8.;
        colors[N - 1] = [0.1, 0.7, 0.2];
        let edits = [(0, rows[0]), (N - 1, rows[N - 1])];
        let tints = [(Some(N - 1), colors[N - 1])];
        assert_eq!(
            bridge.sync_draw_edits(7, 5, 5, N, &edits, &tints)?,
            2 * size_of::<Instance>()
        );
        assert_eq!(bridge.sync_draw_edits(7, 5, 5, N, &edits, &tints)?, 0);
        let profile = bridge.take_stream_profile();
        assert_eq!(profile.instance_writes, 2);
        assert_eq!(profile.instance_allocations, 0);
        assert_eq!(bridge.scratch.capacity(), 0);
        assert_eq!(
            bridge.renderer.resident_instances(7).unwrap().as_ptr(),
            base
        );
        assert_eq!(
            bridge.sync(7, 5, &[], rows.as_flattened(), colors.as_flattened())?,
            0
        );
        // Full-transform updates preserve the accepted allocation as well.
        let base = bridge.renderer.resident_instances(7).unwrap().as_ptr();
        bridge.scratch = Vec::new();
        let mut dense = Vec::with_capacity(N);
        for (i, row) in rows.iter_mut().enumerate() {
            row[14] += 1.;
            dense.push((i, *row));
        }
        assert_eq!(
            bridge.sync_matrix_edits(7, 5, N, &dense)?,
            N * size_of::<Instance>()
        );
        assert_eq!(bridge.sync_matrix_edits(7, 5, N, &dense)?, 0);
        assert_eq!(bridge.scratch.capacity(), 0);
        assert_eq!(
            bridge.renderer.resident_instances(7).unwrap().as_ptr(),
            base
        );
        assert_eq!(
            bridge.sync(7, 5, &[], rows.as_flattened(), colors.as_flattened())?,
            0
        );
        bridge.remove(7);
        assert!(bridge.sync_draw_edits(7, 5, 3, 4, &[], &[]).is_err());
        // Direct pose batch sync matches full matrix sync for identity and parented batches.
        bridge.upload(8, vertices.as_flattened(), vec![0, 1, 2], 0, 0, vec![], 0)?;
        let mut graph =
            crate::behavior::BehaviorGraph::new(&[1., 0., 1., 0., 0.], &[0, 0]).unwrap();
        let p0 = [
            1., 2., 3., 0., 0., 0., 1., 1., 1., 0., 0., 0., 1., 0., -1., -1., -1., -1., -1., -1.,
            -1., -1.,
        ];
        let mut p1 = p0;
        p1[13] = -1.;
        p1[17] = 1.;
        let ids = graph.configure_poses(&[p0, p1].concat()).unwrap();
        graph.update(4.5, &[]).unwrap();
        let parent = [
            1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 10., 0., 0., 1.,
        ];
        let expected: Vec<f32> = ids
            .iter()
            .flat_map(|&id| {
                let local = crate::behavior::pose(id).unwrap().local();
                tide3d::transform_tree::product(&parent, &local).map(|v| v as f32)
            })
            .collect();
        bridge.sync_poses(8, 2, &parent, &ids, &[0.5, 0.25, 0.75])?;
        assert_eq!(
            bridge.sync(8, 2, &[], &expected, &[0.5, 0.25, 0.75, 0.5, 0.25, 0.75],)?,
            0
        );
        assert!(bridge.sync_poses(8, 2, &[], &[0], &[]).is_err());
        assert!(bridge.sync_poses(8, 255, &[], &ids, &[]).is_err());
        assert!(bridge.sync_poses(8, 2, &[1., 2.], &ids, &[]).is_err());
        bridge.remove(8);
        Ok(())
    }

    #[test]
    fn planar_choice_requires_identity_and_respects_threshold_and_overrides() {
        let (_, identity) = layout(0, &Mat4::IDENTITY.to_cols_array()).unwrap();
        assert!(!Mode::Auto.candidate(511, identity));
        assert!(Mode::Auto.candidate(512, identity));
        assert!(Mode::Auto.candidate(4095, identity));
        assert!(Mode::Auto.candidate(4096, identity));
        assert!(!Mode::Full.candidate(4095, identity));
        assert!(Mode::Full.candidate(4096, identity));
        assert!(Mode::Planar.candidate(1, identity));
        assert!(!Mode::Dense.candidate(100_000, identity));
        assert!(!Mode::Planar.candidate(0, identity));
        let mut translated = Mat4::IDENTITY.to_cols_array();
        translated[12] = 4.;
        let (_, parent) = layout(0, &translated).unwrap();
        assert!(!Mode::Planar.candidate(5000, parent));
        assert!(layout(u32::MAX, &[]).is_err());
        assert!(layout(0, &[0.; 15]).is_err());
        assert!(layout(0, &[f32::NAN; 16]).is_err());
    }
}
