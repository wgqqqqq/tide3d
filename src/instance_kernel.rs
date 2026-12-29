//! Persistent compute state with a replaceable renderer-owned instance output.
//! The application owns the fixed step, dispatch order and observation points.
use gpu::BufferUsages as Usage;
use wgpu as gpu;

/// Group 0 has mutable state, immutable data, controls, writable instance
/// records (17 words per visible slot), a report, and a vec4u dispatch uniform.
/// Bindings 0..4 are storage buffers. The shader may omit unused bindings.
pub struct InstanceKernel {
    device: gpu::Device,
    queue: gpu::Queue,
    pipeline: gpu::ComputePipeline,
    storage: [gpu::Buffer; 5],
    output: Option<(Option<gpu::Buffer>, gpu::BindGroup)>,
    scratch: Option<gpu::Buffer>,
    writes_instances: bool,
    config: Option<[u32; 4]>,
    groups: u32,
}

fn validate(shader: &str, limits: &gpu::Limits, lengths: [u64; 6]) -> Result<bool, String> {
    use naga::{AddressSpace, ShaderStage, StorageAccess, valid};
    let module = naga::front::wgsl::parse_str(shader).map_err(|e| e.emit_to_string(shader))?;
    let info = valid::Validator::new(valid::ValidationFlags::all(), valid::Capabilities::empty())
        .validate(&module)
        .map_err(|e| e.emit_to_string(shader))?;
    let (index, entry) = module
        .entry_points
        .iter()
        .enumerate()
        .find(|(_, e)| e.name == "main" && e.stage == ShaderStage::Compute)
        .ok_or("Expected a compute entry point named main")?;
    let [x, y, z] = entry.workgroup_size;
    if y != 1
        || z != 1
        || x == 0
        || x > limits.max_compute_workgroup_size_x
        || x > limits.max_compute_invocations_per_workgroup
        || !module.overrides.is_empty()
    {
        return Err("Expected a supported 1D workgroup with no pipeline overrides".into());
    }
    let mut layout = naga::proc::Layouter::default();
    layout.update(module.to_ctx()).map_err(|e| e.to_string())?;
    let mut shared = 0u64;
    let mut has_output = false;
    let mut writes = false;
    for (handle, var) in module.global_variables.iter() {
        let size = u64::from(layout[var.ty].size);
        if var.space == AddressSpace::WorkGroup {
            shared += size.next_multiple_of(16);
        }
        let Some(key) = var.binding.as_ref() else {
            continue;
        };
        let i = key.binding as usize;
        let valid = match var.space {
            AddressSpace::Uniform => i == 5,
            AddressSpace::Storage { access } => {
                i < 5 && access.contains(StorageAccess::STORE) == matches!(i, 0 | 3 | 4)
            }
            _ => false,
        };
        if key.group != 0 || !valid || size > lengths[i] {
            return Err(format!(
                "Incompatible instance kernel binding {}:{}",
                key.group, i
            ));
        }
        let store = info.get_entry_point(index)[handle].contains(naga::valid::GlobalUse::WRITE);
        if i == 3 && !store {
            return Err("Declared instance output is never written".into());
        }
        writes |= store;
        has_output |= i == 3;
    }
    if !writes || shared > u64::from(limits.max_compute_workgroup_storage_size) {
        return Err("Expected a writable kernel within workgroup memory limits".into());
    }
    Ok(has_output)
}

impl InstanceKernel {
    /// Upload seed and control data once. The output buffer can change between
    /// dispatches without changing the simulation. Each report begins at zero.
    pub fn new(
        device: &gpu::Device,
        queue: &gpu::Queue,
        shader: &str,
        groups: u32,
        buffers: [&[u32]; 3],
        report_words: u32,
    ) -> Result<Self, String> {
        let limits = device.limits();
        let [state, data, control] = buffers;
        let sizes = [state, data, control].map(|b| std::mem::size_of_val(b) as u64);
        let report = 4 * u64::from(report_words);
        if groups == 0
            || groups > limits.max_compute_workgroups_per_dimension
            || sizes.iter().copied().chain([report]).any(|n| {
                n == 0 || n > limits.max_buffer_size || n > limits.max_storage_buffer_binding_size
            })
        {
            return Err("Unsupported GPU kernel size or device storage limit".into());
        }
        let writes_instances = validate(
            shader,
            &limits,
            [sizes[0], sizes[1], sizes[2], 68, report, 16],
        )?;
        if limits.max_storage_buffers_per_shader_stage < 4 + u32::from(writes_instances) {
            return Err("Insufficient storage bindings for kernel".into());
        }
        let module = device.create_shader_module(gpu::ShaderModuleDescriptor {
            label: Some("instance kernel"),
            source: gpu::ShaderSource::Wgsl(shader.into()),
        });
        let layout = device.create_bind_group_layout(&gpu::BindGroupLayoutDescriptor {
            label: Some("instance kernel"),
            entries: &(0..6)
                .filter(|&i| i != 3 || writes_instances)
                .map(|i| gpu::BindGroupLayoutEntry {
                    binding: i as u32,
                    visibility: gpu::ShaderStages::COMPUTE,
                    ty: gpu::BindingType::Buffer {
                        ty: if i == 5 {
                            gpu::BufferBindingType::Uniform
                        } else {
                            gpu::BufferBindingType::Storage {
                                read_only: matches!(i, 1 | 2),
                            }
                        },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                })
                .collect::<Vec<_>>(),
        });
        let pipeline_layout = device.create_pipeline_layout(&gpu::PipelineLayoutDescriptor {
            bind_group_layouts: &[Some(&layout)],
            ..Default::default()
        });
        let pipeline = device.create_compute_pipeline(&gpu::ComputePipelineDescriptor {
            label: Some("instance kernel"),
            layout: Some(&pipeline_layout),
            module: &module,
            entry_point: Some("main"),
            compilation_options: Default::default(),
            cache: None,
        });
        let storage = std::array::from_fn(|i| {
            let size = [sizes[0], sizes[1], sizes[2], report, 16][i];
            let usage = match i {
                3 => Usage::STORAGE | Usage::COPY_SRC,
                4 => Usage::UNIFORM | Usage::COPY_DST,
                _ => Usage::STORAGE | Usage::COPY_DST,
            };
            let buffer = device.create_buffer(&gpu::BufferDescriptor {
                label: Some(["state", "data", "controls", "report", "dispatch"][i]),
                usage,
                size,
                mapped_at_creation: false,
            });
            if i < 3 {
                queue.write_buffer(&buffer, 0, bytemuck::cast_slice(buffers[i]));
            }
            buffer
        });
        Ok(Self {
            device: device.clone(),
            queue: queue.clone(),
            pipeline,
            storage,
            output: None,
            scratch: None,
            writes_instances,
            config: None,
            groups,
        })
    }

    /// Update controls between submissions. No implicit model or pose transfer.
    pub fn controls(&self, words: &[u32]) -> Result<(), String> {
        if std::mem::size_of_val(words) as u64 != self.storage[2].size() {
            return Err("Control buffer length cannot change".into());
        }
        self.queue
            .write_buffer(&self.storage[2], 0, bytemuck::cast_slice(words));
        Ok(())
    }

    /// Dispatch before drawing. A zero step refreshes the output only.
    /// Returns the number of configuration bytes written. A steady step
    /// reuses its uniform and bind group, even as every instance moves.
    pub fn dispatch(
        &mut self,
        output: &gpu::Buffer,
        steps: u32,
        slot: u32,
        count: u32,
    ) -> Result<usize, String> {
        if steps > 120
            || slot >= crate::lighting::MAX_MATERIALS as u32
            || count == 0
            || output.size() < 68 * u64::from(count)
            || !output.usage().contains(Usage::STORAGE)
            || output.size() > self.device.limits().max_storage_buffer_binding_size
        {
            return Err("Invalid kernel steps, slot, count or instance storage".into());
        }
        self.encode(Some(output), [steps, slot, count, 0])
    }

    pub fn writes_instances(&self) -> bool {
        self.writes_instances
    }

    /// Advance a bound kernel without a view. Binding 3 still needs a valid
    /// buffer even when visibleCount is zero. Validation caps its minimum
    /// binding size at one instance. Never alias a previous draw allocation.
    pub fn advance(&mut self, steps: u32) -> Result<usize, String> {
        if !self.writes_instances || steps > 120 {
            return Err("Expected a bound kernel and at most 120 fixed steps".into());
        }
        let scratch = self
            .scratch
            .get_or_insert_with(|| {
                self.device.create_buffer(&gpu::BufferDescriptor {
                    label: Some("kernel without projection"),
                    size: 68,
                    usage: Usage::STORAGE,
                    mapped_at_creation: false,
                })
            })
            .clone();
        self.encode(Some(&scratch), [steps, 0, 0, 0])
    }

    /// Dispatch a standalone kernel with no mesh dependency.
    pub fn compute(&mut self, steps: u32) -> Result<usize, String> {
        if steps > 120 {
            return Err("Expected at most 120 fixed steps".into());
        }
        self.encode(None, [steps, 0, 0, 0])
    }

    fn encode(&mut self, output: Option<&gpu::Buffer>, config: [u32; 4]) -> Result<usize, String> {
        if output.is_some() != self.writes_instances {
            return Err(
                "Use dispatch for instance kernels and compute for standalone kernels".into(),
            );
        }
        let changed = self.config != Some(config);
        if changed {
            self.queue
                .write_buffer(&self.storage[4], 0, bytemuck::cast_slice(&config));
            self.config = Some(config);
        }
        if self
            .output
            .as_ref()
            .is_none_or(|(old, _)| old.as_ref() != output)
        {
            let [state, data, controls, report, clock] = &self.storage;
            let group = self.device.create_bind_group(&gpu::BindGroupDescriptor {
                label: Some("instance output"),
                layout: &self.pipeline.get_bind_group_layout(0),
                entries: &[
                    Some(state),
                    Some(data),
                    Some(controls),
                    output,
                    Some(report),
                    Some(clock),
                ]
                .into_iter()
                .enumerate()
                .filter_map(|(i, b)| {
                    b.map(|buffer| gpu::BindGroupEntry {
                        binding: i as u32,
                        resource: buffer.as_entire_binding(),
                    })
                })
                .collect::<Vec<_>>(),
            });
            self.output = Some((output.cloned(), group));
        }
        let mut encoder = self.device.create_command_encoder(&Default::default());
        {
            let mut pass = encoder.begin_compute_pass(&Default::default());
            pass.set_pipeline(&self.pipeline);
            pass.set_bind_group(0, &self.output.as_ref().unwrap().1, &[]);
            pass.dispatch_workgroups(self.groups, 1, 1);
        }
        self.queue.submit([encoder.finish()]);
        Ok(if changed { 16 } else { 0 })
    }

    /// Copy just the compact report at an explicit observation point.
    /// Map this staging buffer asynchronously to avoid blocking a frame.
    pub fn copy_report(&self) -> gpu::Buffer {
        let report = &self.storage[3];
        let size = report.size();
        let staging = self.device.create_buffer(&gpu::BufferDescriptor {
            label: Some("kernel observation"),
            size,
            usage: Usage::MAP_READ | Usage::COPY_DST,
            mapped_at_creation: false,
        });
        let mut encoder = self.device.create_command_encoder(&Default::default());
        encoder.copy_buffer_to_buffer(report, 0, &staging, 0, size);
        self.queue.submit([encoder.finish()]);
        staging
    }
    /// Blocking inspection for native tools, never part of the dispatch loop.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn read(&self) -> Result<Vec<u32>, String> {
        let stage = self.copy_report();
        let slice = stage.slice(..);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(gpu::MapMode::Read, move |result| {
            let _ = tx.send(result);
        });
        self.device
            .poll(gpu::PollType::wait_indefinitely())
            .map_err(|e| e.to_string())?;
        rx.recv()
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        let words =
            bytemuck::cast_slice(&slice.get_mapped_range().map_err(|e| e.to_string())?).to_vec();
        stage.unmap();
        Ok(words)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_invalid_interfaces_before_device_submission() {
        let check = |source: &str| validate(source, &gpu::Limits::default(), [4, 4, 4, 68, 4, 16]);
        assert!(check("bad input").is_err());
        assert!(check("@compute @workgroup_size(1) fn main(){}").is_err());
        assert!(check("@group(0) @binding(3) var<storage,read_write> dst:array<u32>; @compute @workgroup_size(1) fn main(){}").is_err());
        assert_eq!(
            check(
                "@group(0) @binding(4) var<storage,read_write> dst:array<u32>; @compute @workgroup_size(1) fn main(){dst[0]=42u;}"
            ),
            Ok(false)
        );
        for bad in [
            "@group(1) @binding(3)",
            "@group(0) @binding(9)",
            "@group(0) @binding(1)",
        ] {
            assert!(check(&format!("{bad} var<storage, read_write> dst:array<u32>; @compute @workgroup_size(1) fn main(){{dst[0]=0u;}}")).is_err());
        }
        assert!(check("@group(0) @binding(3) var<storage, read_write> dst:array<u32>; @compute @workgroup_size(1) fn main(){dst[0]=0u;}").is_ok());
    }
}
