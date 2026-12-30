//! Verify a single submission that writes A twice and samples each revision.
use super::*;

pub(super) fn check(device: &gpu::Device, queue: &gpu::Queue) {
    let mut t = Targets::default();
    let format = Format::Rgba8Unorm;
    t.image(device, queue, [10, 1, 1, 1], &[]).unwrap();
    t.image(device, queue, [11, 1, 1, 0], &[255; 4]).unwrap();
    t.buffer(
        device,
        12,
        bytemuck::cast_slice(&[-1f32, -1., 3., -1., -1., 3.]),
    )
    .unwrap();
    t.buffer(device, 13, &[0; 64]).unwrap();
    let compile = |t: &mut Targets| {
        t.program(
            device,
            format,
            "#version 450
             layout(location=0) in vec2 pos;
             void main() { gl_Position = vec4(pos, 0.0, 1.0); }",
            "#version 450
             layout(set=0,binding=0,std140) uniform Params { vec4 tint; };
             layout(set=0,binding=1) uniform texture2D src;
             layout(set=0,binding=2) uniform sampler samp;
             layout(location=0) out vec4 pixel;
             void main() { pixel = tint * texture(sampler2D(src,samp),vec2(0.5)); }",
            &[14, 0, 2, 1, 2],
        )
        .unwrap();
    };
    compile(&mut t);
    let output = || {
        device.create_texture(&gpu::TextureDescriptor {
            label: None,
            size: gpu::Extent3d {
                width: 1,
                height: 1,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: gpu::TextureDimension::D2,
            format,
            usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        })
    };
    let outputs = [output(), output()];
    let commands = |texture| [14, 12, 0, 13, 0, 3, 1, 64, 4, texture];
    let mut encoder = device.create_command_encoder(&Default::default());
    let mut data = [0.; 68];
    // A writes red then green. Each screen copy samples A through exactly the
    // same binding, even though the resolved pixels and output views change.
    for _ in 0..2 {
        for (channel, output) in outputs.iter().enumerate() {
            data[64..].copy_from_slice(&[0., 0., 0., 1.]);
            data[64 + channel] = 1.;
            t.encode_offscreen(device, queue, &mut encoder, 10, &commands(11), &data)
                .unwrap();
            data[64..].fill(1.);
            t.draw(
                Frame {
                    device,
                    queue,
                    encoder: &mut encoder,
                    format,
                    target: &output.create_view(&Default::default()),
                    size: (1, 1),
                },
                0,
                &commands(10),
                &data,
            )
            .unwrap();
        }
    }
    assert_eq!(t.passes.get_mut().unwrap().stats, [5, 3, 3 * 68 * 4, 3, 5]);
    // Replacing any dependency before submit must retire just our handle.
    // Use the old draw bytes after each replacement to catch stale hits.
    data[64..].copy_from_slice(&[1., 0., 0., 1.]);
    for revision in 0..4 {
        match revision {
            0 => t.image(device, queue, [11, 1, 1, 0], &[0; 4]).unwrap(),
            1 => t.buffer(device, 13, &[0; 64]).unwrap(),
            2 => compile(&mut t),
            _ => t.image(device, queue, [10, 2, 2, 1], &[]).unwrap(),
        }
        t.encode_offscreen(device, queue, &mut encoder, 10, &commands(11), &data)
            .unwrap();
        assert_eq!(t.passes.get_mut().unwrap().stats[1], 4 + revision);
    }
    // A queue write would change both samples of this resident source.
    // The later pass keeps its bindings and observes only the updated texel.
    let patched = [output(), output()];
    assert!(
        t.patch_image(device, &mut encoder, [11, 1, 0, 1], &[0; 4])
            .is_err()
    );
    assert!(
        t.patch_image(device, &mut encoder, [11, 0, 0, 1], &[0; 5])
            .is_err()
    );
    data[64..].fill(1.);
    for (index, target) in patched.iter().enumerate() {
        if index == 1 {
            t.patch_image(device, &mut encoder, [11, 0, 0, 1], &[0, 0, 255, 255])
                .unwrap();
        }
        t.draw(
            Frame {
                device,
                queue,
                encoder: &mut encoder,
                format,
                target: &target.create_view(&Default::default()),
                size: (1, 1),
            },
            0,
            &commands(11),
            &data,
        )
        .unwrap();
    }
    t.release(11);
    // An invalid canvas draw must leave the earlier work in this encoder
    // submit-ready and the last accepted presentation untouched.
    assert_eq!(
        t.draw(
            Frame {
                device,
                queue,
                encoder: &mut encoder,
                format,
                target: &patched[1].create_view(&Default::default()),
                size: (1, 1),
            },
            0,
            &commands(11),
            &data,
        )
        .unwrap_err(),
        "Missing texture"
    );
    assert_eq!(
        t.encode_offscreen(device, queue, &mut encoder, 10, &commands(11), &data)
            .unwrap_err(),
        "Missing texture"
    );
    drop(t);
    queue.submit([encoder.finish()]);
    assert_eq!(
        crate::capture::readback(device, queue, &patched[0], &|| {}).unwrap(),
        [0; 4]
    );
    assert_eq!(
        crate::capture::readback(device, queue, &patched[1], &|| {}).unwrap(),
        [0, 0, 255, 255]
    );
    for (output, pixel) in outputs.iter().zip([[255, 0, 0, 255], [0, 255, 0, 255]]) {
        assert_eq!(
            crate::capture::readback(device, queue, output, &|| {}).unwrap(),
            pixel
        );
    }
}
