use super::*;

// Unrelated to either network traffic or planar motion. A caller-owned
// compute shader emits world matrices directly to the draw allocation.
#[test]
#[ignore = "requires compute and indexed indirect draws"]
fn resident_output_transitions_and_visibility() -> Result<()> {
    let mut rig = Rig::new()?;
    let (d, q) = (&rig.device, &rig.queue);
    let module = d.create_shader_module(gpu::ShaderModuleDescriptor {
        label: None,
        source: gpu::ShaderSource::Wgsl(
            r#"
struct Instance { matrix: array<f32, 16>, color: u32 }
@group(0) @binding(0) var<storage, read_write> output: array<Instance>;

@compute @workgroup_size(64)
fn write_rows(@builtin(global_invocation_id) id: vec3u) {
    let i = id.x;
    if i >= arrayLength(&output) { return; }
    let x = f32(i % 17u) / 16.0 - 0.5;
    let y = select(4.0, 0.5, i % 3u == 0u);
    output[i].matrix = array<f32, 16>(
        1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, 0.5, 1
    );
    output[i].color = 0x01ffffffu;
}
@compute @workgroup_size(64)
fn hide(@builtin(global_invocation_id) id: vec3u) {
    if id.x < arrayLength(&output) { output[id.x].matrix[13] = 4.0; }
}"#
            .into(),
        ),
    });
    let make = |entry_point| {
        d.create_compute_pipeline(&gpu::ComputePipelineDescriptor {
            label: None,
            layout: None,
            module: &module,
            entry_point: Some(entry_point),
            compilation_options: Default::default(),
            cache: None,
        })
    };
    let write = make("write_rows");
    let hide = make("hide");
    let mut r = rig.renderer()?;
    let mut reference = rig.renderer()?;
    assert!(!r.supports_resident_output(d, 0));
    assert!(!r.supports_resident_output(d, usize::MAX));
    assert!(r.resident_output(d, q, 55, 1).is_err());
    for mode in [RenderMode::Direct, RenderMode::GpuDriven] {
        rig.app.set_render_mode(mode);
        let driven = mode == RenderMode::GpuDriven;
        for n in [10003usize, 1, 513, 100003, 100] {
            let bytes = (n * 68) as u64;
            let visible = driven.then_some(n.div_ceil(3) as u32);
            let cull = if !driven {
                0
            } else if n <= 512 {
                1
            } else {
                3
            };
            let encode = |source: &gpu::Buffer, pipeline: &gpu::ComputePipeline| {
                let group = d.create_bind_group(&gpu::BindGroupDescriptor {
                    label: None,
                    layout: &pipeline.get_bind_group_layout(0),
                    entries: &[gpu::BindGroupEntry {
                        binding: 0,
                        resource: gpu::BindingResource::Buffer(gpu::BufferBinding {
                            buffer: source,
                            offset: 0,
                            size: gpu::BufferSize::new(bytes),
                        }),
                    }],
                });
                let mut encoder = d.create_command_encoder(&Default::default());
                {
                    let mut pass = encoder.begin_compute_pass(&Default::default());
                    pass.set_pipeline(pipeline);
                    pass.set_bind_group(0, &group, &[]);
                    pass.dispatch_workgroups(n.div_ceil(64) as u32, 1, 1);
                }
                encoder
            };
            let expected: Vec<_> = (0..n)
                .map(|i| {
                    let mut row = model([(i % 17) as f32 / 16. - 0.5, 0.5, 0., -1.], 1);
                    row.matrix[13] = if i % 3 == 0 { 0.5 } else { 4. };
                    row
                })
                .collect();
            reference.sync(d, q, 1, &expected)?;
            let image = rig.check(&mut reference, visible, 0, cull)?;
            assert!(image.as_chunks::<4>().0.iter().any(|p| *p != image[..4]));

            // A pending planar expansion must not overwrite the compute output.
            let poses = vec![[0., 0.5, 0., -1.]; n];
            r.sync_planar(d, q, 1, &poses, 0)?;
            let source = r.resident_output_with_slot(d, q, 1, n, 1)?;
            assert!(r.resident_instances(1).is_none());
            assert!(r.resident_output(d, q, 1, 0).is_err());
            assert!(r.resident_output_with_slot(d, q, 1, n, 255).is_err());
            assert!(r.sync_planar(d, q, 1, &[[f32::NAN; 4]], 0).is_err());
            assert!(r.resident_instances(1).is_none());
            assert!(rig.check_encoded(&mut r, encode(&source, &write), visible, 0, cull)? == image);
            assert!(rig.check(&mut r, visible, 0, 0)? == image);

            // Reusing an allocation still invalidates the old culling result.
            assert_eq!(source, r.resident_output_with_slot(d, q, 1, n, 1)?);
            let empty =
                rig.check_encoded(&mut r, encode(&source, &hide), driven.then_some(0), 0, cull)?;
            assert!(empty != image);
            assert!(empty.as_chunks::<4>().0.iter().all(|p| *p == empty[..4]));
            assert_eq!(r.sync(d, q, 1, &expected)?.bytes, n * 68);
            assert_eq!(r.resident_instances(1).unwrap(), expected);
            assert!(rig.check(&mut r, visible, 0, cull)? == image);

            r.resident_output(d, q, 1, 1)?;
            assert_eq!(r.sync_planar_delta(d, q, 1, &poses, 0)?.bytes, n * 16);
            assert_eq!(r.resident_instances(1).unwrap().len(), n);
            rig.check(&mut r, driven.then_some(n as u32), 1, cull)?;
            r.resident_output(d, q, 1, n)?;
            r.sync_planar_flow(d, q, 1, &poses, [-1., -1., 1., 1.], 0)?;
            assert_eq!(r.resident_instances(1).unwrap().len(), n);
            rig.check(&mut r, driven.then_some(n as u32), 1, cull)?;
            r.resident_output(d, q, 1, n)?;
            r.sync(d, q, 1, &[])?;
            assert_eq!(r.stats().instances, 0);
        }
    }

    // Transparent streams have one object sort key. A producer-owned instance
    // must blend like the identical CPU input, without acquiring a CPU shadow.
    let mut row = model([0., 0.5, 0., -1.], 0);
    row.matrix[0] = 8.;
    row.matrix[5] = 8.;
    reference.sync(d, q, 1, &[row])?;
    let source = r.resident_output(d, q, 1, 1)?;
    q.write_buffer(&source, 0, bytemuck::bytes_of(&row));
    let mut view = [0.; 56];
    view[..16].copy_from_slice(&Mat4::IDENTITY.to_cols_array());
    view[25] = 1.;
    let blended = |renderer: &mut BatchRenderer, opacity: f32| -> Result<Vec<u8>> {
        let mut encoder = d.create_command_encoder(&Default::default());
        let mut settings = App::new();
        settings.set_render_mode(RenderMode::GpuDriven);
        renderer.render_three(
            Frame {
                device: d,
                queue: q,
                target: &rig.view,
                encoder: &mut encoder,
                format: rig.target.format(),
                size: (64, 64),
            },
            &mut settings,
            &view,
            &[1., 1., 1., 32. + (255. - opacity) * 256., 0., 1., 0., 0.],
        )?;
        rig.read_frame(renderer, encoder, Some(1))
    };
    let half = blended(&mut r, 128.)?;
    assert!(half.as_chunks::<4>().0.iter().any(|p| *p != half[..4]));
    assert!(half == blended(&mut reference, 128.)?);
    assert!(half != blended(&mut r, 255.)?);
    assert!(r.resident_instances(1).is_none());
    r.remove(1);
    assert!(r.resident_output(d, q, 1, 1).is_err());
    Ok(())
}

#[test]
#[ignore = "requires a compute adapter"]
fn projection_free_steps_keep_state_without_touching_draw_storage() -> Result<()> {
    use tide3d::instance_kernel::InstanceKernel;
    let rig = Rig::new()?;
    let (d, q) = (&rig.device, &rig.queue);
    let mut kernel = InstanceKernel::new(
        d,
        q,
        r#"
        @group(0) @binding(0) var<storage,read_write> state: array<u32>;
        @group(0) @binding(3) var<storage,read_write> poses: array<u32>;
        @group(0) @binding(4) var<storage,read_write> report: array<u32>;
        @group(0) @binding(5) var<uniform> config: vec4u;
        @compute @workgroup_size(1) fn main() {
            state[0] += config.x;
            report[0] = state[0];
            report[1] = config.z;
            report[2] = arrayLength(&poses);
            report[3] = poses[0];
            if config.z != 0u { poses[0] = state[0]; }
        }"#,
        1,
        [&[0], &[0], &[0]],
        4,
    )?;
    let output = d.create_buffer(&gpu::BufferDescriptor {
        label: None,
        size: 68 * 16,
        usage: gpu::BufferUsages::STORAGE,
        mapped_at_creation: false,
    });
    assert!(kernel.compute(1).is_err());
    assert!(kernel.advance(121).is_err());
    assert_eq!(kernel.advance(120)?, 16);
    assert_eq!(kernel.advance(120)?, 0);
    assert_eq!(kernel.read()?, [240, 0, 17, 0]);
    kernel.dispatch(&output, 1, 0, 16)?;
    assert_eq!(kernel.read()?, [241, 16, 272, 0]);
    kernel.advance(1)?;
    assert_eq!(kernel.read()?, [242, 0, 17, 0]);
    kernel.dispatch(&output, 0, 0, 16)?;
    assert_eq!(kernel.read()?, [242, 16, 272, 241]);
    Ok(())
}
