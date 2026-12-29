use super::*;
use crate::{Mat4, Material, Mesh, Vertex, driven::Allocation};

#[test]
fn wrapped_velocity_preserves_low_bits_and_signed_half_steps() {
    let huge = (1_u64 << 59) as f32;
    let rows = [
        [0., 0., huge, -huge],
        [0., 0., -huge, huge],
        [0., 0., f32::MAX.next_down(), f32::MAX],
        [0., 0., 2048.5 * 60. / 1024., -2047.5 * 60. / 1024.],
    ];
    let flow = Flow::new(&rows, [0., 0., 2., 2047. / 1024.], 0).unwrap();
    // For integer magnitudes, compute the reference with exact integers as
    // ((abs(v) * 1024 + 30) / 60) % span, then wrap negative directions.
    assert_eq!(flow.seeds[0][2..4], [137, 2047 - 410]);
    assert_eq!(flow.seeds[1][2..4], [2048 - 137, 410]);
    assert_eq!(flow.seeds[2][2..4], [1775, 1229]);
    assert_eq!(flow.seeds[3][2..4], [1, 2046]);
}

#[test]
#[ignore = "requires compute and storage buffers"]
fn live_positions_match_opt_in_snapshots() -> Result<(), Box<dyn std::error::Error>> {
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let mesh = Mesh {
        vertices: [[0., 0., 0.], [0., 1., 0.], [1., 0., 0.]]
            .map(|position| Vertex {
                position,
                normal: [0., 0., 1.],
                uv: [0.; 2],
            })
            .to_vec(),
        indices: vec![0, 1, 2],
        material: Material::default(),
        transform: Mat4::IDENTITY,
    };
    let mut renderer = DrivenRenderer::new(&device);
    renderer.upload_key(&device, &queue, Key::External(1), &mesh, &mesh)?;
    let seeds: Vec<_> = (0..100_003)
        .map(|i| {
            let k = i as f32;
            [
                k * 0.125 - 8000.,
                -k * 0.0625,
                (k % 23. - 11.) * 2.3,
                (k % 17. - 8.) * 3.4,
            ]
        })
        .collect();
    let bytes = seeds.len() as u64 * STRIDE;
    let buffer = |usage| {
        device.create_buffer(&gpu::BufferDescriptor {
            label: None,
            size: bytes,
            mapped_at_creation: false,
            usage,
        })
    };
    // Only the test allocation requests readback support.
    let source = buffer(Usage::STORAGE | Usage::VERTEX | Usage::COPY_DST | Usage::COPY_SRC);
    renderer.batches[0].data = Some(Allocation {
        source: source.clone(),
        lists: None,
    });
    let readback = buffer(Usage::MAP_READ | Usage::COPY_DST);
    for bounds in [
        [-16384., -16384., 16384., 16383.749],
        [-17.375, -230.123, 19.409, 155.11],
        [0., 0., 1. / 1024., 1. / 1024.],
    ] {
        renderer.sync_planar_flow(&device, &queue, 1, &seeds, bounds, 131)?;
        for (steps, seek) in [
            (0, false),
            (1, true),
            (2, true),
            (3, true),
            (120, false),
            (121, false),
            (u32::MAX, true),
            (53, true),
            (0, true),
        ] {
            assert_eq!(
                renderer.step_planar_flow(&queue, 1, steps, seek)?,
                SyncStats::default()
            );
            if seek && matches!(steps, 1..=3) {
                let stream = renderer.batches[0].planar.as_ref().unwrap();
                assert_eq!(stream.flow.as_ref().unwrap().config[2..4], [1, 0]);
            }
            let mut encoder = device.create_command_encoder(&Default::default());
            renderer.expand_planar(&mut encoder);
            encoder.copy_buffer_to_buffer(&source, 0, &readback, 0, bytes);
            queue.submit([encoder.finish()]);
            let (tx, rx) = std::sync::mpsc::channel();
            readback
                .slice(..)
                .map_async(gpu::MapMode::Read, move |s| tx.send(s).unwrap());
            device.poll(gpu::PollType::wait_indefinitely())?;
            rx.recv()??;
            let data = readback.slice(..).get_mapped_range()?;
            let expected = renderer.external_instances(1).unwrap();
            let rows = bytemuck::cast_slice::<_, Instance>(&data);
            assert_eq!(expected.len(), rows.len());
            assert_eq!(
                bytemuck::bytes_of(renderer.batches[0].first().unwrap()),
                bytemuck::bytes_of(&rows[0]),
                "transparent sort key, bounds {bounds:?}, step {steps}, seek {seek}"
            );
            for (i, (a, b)) in expected.iter().zip(rows).enumerate() {
                assert_eq!(
                    bytemuck::bytes_of(a),
                    bytemuck::bytes_of(b),
                    "row {i}, bounds {bounds:?}, step {steps}, seek {seek}"
                );
            }
            drop(data);
            readback.unmap();
        }
    }
    Ok(())
}
