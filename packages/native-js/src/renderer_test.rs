use super::*;

/// Exercise actual texture and mesh ownership across a QuickJS renderer lease.
#[test]
#[ignore = "requires a wgpu adapter"]
fn renderer_retirement_waits_for_the_enqueued_view() {
    let instance = wgpu::Instance::default();
    let adapter = pollster::block_on(instance.request_adapter(&Default::default())).unwrap();
    let (device, queue) = pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor {
        required_features: tide3d::driven::optional_features(&adapter),
        ..Default::default()
    }))
    .unwrap();
    let scene =
        NativeScene::new(&device, &queue, "const a = __tideHost.connect()", 64, 64).unwrap();
    let run = |script: &str| {
        scene.context.with(|ctx| {
            ctx.eval::<(), _>(script)
                .catch(&ctx)
                .map_err(|e| e.to_string())
        })
    };
    let vertices = [
        0., 0., 0., 0., 0., 1., 0., 0., 1., 0., 0., 0., 0., 1., 1., 0., 0., 1., 0., 0., 0., 1., 0.,
        1.,
    ];
    let upload = || {
        scene
            .host
            .borrow_mut()
            .bridge
            .upload(1, &vertices, vec![0, 1, 2], 1, 1, vec![255; 4], 1)
            .unwrap();
    };
    let reference_image = || {
        scene
            .host
            .borrow_mut()
            .bridge
            .upload(2, &vertices, vec![0, 1, 2], 0, 0, vec![], 1)
    };
    upload();
    assert!(run("__tideHost.connect()").is_err());
    run(r#"
        const view = new Float32Array(56);
        view[0] = view[5] = view[10] = view[15] = 1;
        view[18] = 3;
        view[25] = 1;
        a.sync(1, 0, [], view.subarray(0, 16), new Float32Array());
        a.render(64, 64, view, [1, 1, 1, 0, 0, 1, 0, 0]);
        a.remove(1);
        const resident = a.residency();
        if (resident[0] !== 1 || resident[1] !== 1 || !resident[2] ||
            resident[3] !== 68 || resident[4] !== 0 || resident[6] !== 1)
          throw Error('Premature release while pending');
        a.free(); a.free();
    "#)
    .unwrap();
    assert!(run("__tideHost.connect()").is_err());
    assert_eq!(scene.host.borrow().retired.len(), 2);
    reference_image().unwrap();
    let format = wgpu::TextureFormat::Rgba8Unorm;
    let target = device.create_texture(&wgpu::TextureDescriptor {
        label: None,
        size: wgpu::Extent3d {
            width: 64,
            height: 64,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
        view_formats: &[],
    });
    let mut encoder = device.create_command_encoder(&Default::default());
    let stats = scene
        .host
        .borrow_mut()
        .present(Frame {
            device: &device,
            queue: &queue,
            target: &target.create_view(&Default::default()),
            format,
            size: (64, 64),
            encoder: &mut encoder,
        })
        .unwrap();
    assert_eq!(stats.instances, 1);
    scene.host.borrow_mut().finish();
    queue.submit([encoder.finish()]);
    assert_eq!(scene.host.borrow().epoch, 1);
    assert!(reference_image().is_err());
    run("const b = __tideHost.connect(); if (b.residency().some(Boolean)) throw Error('stale draw')")
        .unwrap();
    upload();
    run("a.remove(1); a.free()").unwrap();
    reference_image().unwrap();
    run("b.free()").unwrap();
    assert_eq!(scene.host.borrow().epoch, 2);
    assert!(reference_image().is_err());
}

/// Compare the packed QuickJS stream to ordinary Matrix4 inputs. An exact
/// match requires zero payload writes when the ordinary writer takes over.
#[test]
#[ignore = "requires a wgpu adapter"]
fn transform_packets_snapshot_inputs_and_account_for_actual_writes()
-> Result<(), Box<dyn std::error::Error>> {
    let adapter =
        pollster::block_on(wgpu::Instance::default().request_adapter(&Default::default()))?;
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let scene = NativeScene::new(
        &device,
        &queue,
        r#"
        const api = __tideHost.connect();
        const vertices = new Float32Array([
          0,0,0, 0,0,1, 0,0,
          1,0,0, 0,0,1, 1,0,
          0,1,0, 0,0,1, 0,1,
        ]);
        api.upload(7, vertices, new Uint32Array([0,1,2]), 0, 0, new Uint8Array());
        const program = new Float64Array([
          0,1,0, 0,0,0, 1,0,0, 2,0,0, 3,3,2,
          0,1,1,4, 1,0,1,1, 1,1,0,1,
        ]);
        const attributes = new Float64Array([2,-1,2]);
        api.transform_setup(7, program, attributes);
        program.fill(99);
        attributes.fill(99);
        const empty = new Float32Array();
        const write = t => api.transform_sync(7, 3, empty, t);
        if (write(0.25) !== 136 || write(0.25) !== 0 || write(0.5) !== 136)
          throw Error('Incorrect transform write count');
        const expected = new Float32Array([
          1,0,0,0, 0,1,0,0, 0,0,1,0, -0.5,0,0,1,
          1,0,0,0, 0,1,0,0, 0,0,1,0,  2.5,0,0,1,
        ]);
        if (api.sync(7, 3, empty, expected, empty) !== 0)
          throw Error('Transform snapshot differs from manual instances');
    "#,
        16,
        16,
    );
    queue.submit([]);
    device.poll(wgpu::PollType::wait_indefinitely())?;
    let scene = scene?;
    assert_eq!(scene.host.borrow().bytes, 272);
    let p = scene.take_stream_profile();
    assert_eq!(
        (
            p.transform_instances,
            p.transform_batches,
            p.transform_skips
        ),
        (4, 2, 1)
    );
    assert_eq!((p.instance_writes, p.instance_allocations), (2, 1));
    assert_eq!(scene.take_stream_profile().instance_writes, 0);
    Ok(())
}
