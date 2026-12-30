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
        a.remove(1); a.free(); a.free();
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
    run("const b = __tideHost.connect()").unwrap();
    upload();
    run("a.remove(1); a.free()").unwrap();
    reference_image().unwrap();
    run("b.free()").unwrap();
    assert_eq!(scene.host.borrow().epoch, 2);
    assert!(reference_image().is_err());
}
