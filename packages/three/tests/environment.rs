//! cargo test --locked -p tide3d-three --test environment -- --ignored
#![cfg(not(target_arch = "wasm32"))]
use tide3d::{Frame, Mat4, wgpu};
use tide3d_three::{Bridge, capture};

#[test]
#[ignore = "requires a wgpu adapter"]
fn hdr_reentry_restores_pixels_without_rebaking() -> Result<(), Box<dyn std::error::Error>> {
    let adapter =
        pollster::block_on(wgpu::Instance::default().request_adapter(&Default::default()))?;
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let mut bridge = Bridge::new(&device, &queue);
    let target = device.create_texture(&wgpu::TextureDescriptor {
        label: None,
        size: wgpu::Extent3d {
            width: 16,
            height: 16,
            depth_or_array_layers: 1,
        },
        dimension: wgpu::TextureDimension::D2,
        format: capture::FORMAT,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        sample_count: 1,
        mip_level_count: 1,
        view_formats: &[],
    });
    let vertices =
        [[-1., -1.], [1., -1.], [-1., 1.], [1., 1.]].map(|[x, y]| [x, y, 0.5, 0., 0., 1., 0., 0.]);
    let identity = Mat4::IDENTITY.to_cols_array();
    bridge.upload(
        1,
        vertices.as_flattened(),
        vec![0, 1, 2, 2, 1, 3],
        0,
        0,
        vec![],
        0,
    )?;
    bridge.sync(1, 0, &[], &identity, &[])?;
    let mut view = [0.; 56];
    view[..16].copy_from_slice(&identity);
    view[18] = 2.;
    view[25] = 1.;
    view[55] = 1.;
    let draw = |bridge: &mut Bridge| -> Result<Vec<u8>, Box<dyn std::error::Error>> {
        let mut encoder = device.create_command_encoder(&Default::default());
        bridge.draw(
            Frame {
                device: &device,
                queue: &queue,
                target: &target.create_view(&Default::default()),
                encoder: &mut encoder,
                format: capture::FORMAT,
                size: (16, 16),
            },
            &view,
            &[1., 1., 1., 3., 0., 0.5, 0., 0.],
        )?;
        queue.submit([encoder.finish()]);
        capture::readback(&device, &queue, &target, &|| {})
    };
    let dark = draw(&mut bridge)?;
    // Linear red RGBA16F plus an independently bound refraction panorama.
    let red = [0, 60, 0, 0, 0, 0, 0, 60];
    bridge.environment_hdr_probe(1, 1, &red, false, true)?;
    let handle = bridge.environment_retain()?;
    let lit = draw(&mut bridge)?;
    assert!(lit[0] > dark[0] + 80);
    let cold = bridge.environment_stats();
    assert_eq!((cold.uploads, cold.prefilters, cold.hits), (2, 1, 0));
    assert_eq!(cold.upload_bytes, 6 * 256 * 256 * 8 + 8);
    assert!(cold.resident_bytes > cold.upload_bytes);
    assert!(bridge.environment_bind(0));
    assert_eq!(draw(&mut bridge)?, dark);
    assert!(bridge.environment_bind(handle));
    assert_eq!(draw(&mut bridge)?, lit);
    let hot = bridge.environment_stats();
    assert_eq!((hot.uploads, hot.prefilters, hot.hits), (2, 1, 1));
    assert_eq!(hot.resident_bytes, cold.resident_bytes);
    bridge.environment_light(0., 0.6)?;
    assert_eq!(draw(&mut bridge)?, dark);

    bridge.environment_cube(1, &[0, 255, 0, 255].repeat(6), false, false, 0.)?;
    let green = bridge.environment_retain()?;
    let second = draw(&mut bridge)?;
    assert!(second[1] > dark[1] + 80 && second[0] == dark[0]);
    bridge.environment_release(handle);
    assert_eq!(bridge.environment_stats().entries, 1);
    assert!(!bridge.environment_bind(handle));
    assert_eq!(draw(&mut bridge)?, second);
    bridge.environment_release(green);
    assert_eq!(bridge.environment_stats().resident_bytes, 0);
    assert_eq!(draw(&mut bridge)?, dark);

    // Only the renderer owns the inactive probes. An LRU eviction must
    // expire the host handle as well, even for byte-identical sources.
    let mut revisions = Vec::new();
    for _ in 0..4 {
        bridge.environment_cube(1, &[255; 24], false, false, 0.)?;
        revisions.push(bridge.environment_retain()?);
        bridge.environment_light(0., 0.)?;
        draw(&mut bridge)?;
    }
    let stats = bridge.environment_stats();
    assert_eq!((stats.entries, stats.evictions), (3, 1));
    assert!(!bridge.environment_bind(revisions[0]));
    let old = revisions[1];
    assert!(bridge.environment_bind(old));
    bridge.clear();
    assert_eq!(bridge.environment_stats().entries, 0);
    assert_eq!(bridge.environment_stats().uploads, 0);
    bridge.environment_cube(1, &[255; 24], false, false, 0.)?;
    let new = bridge.environment_retain()?;
    assert_ne!(old, new);
    assert!(!bridge.environment_bind(old));
    bridge.environment_release(old);
    assert!(bridge.environment_bind(new));
    Ok(())
}
