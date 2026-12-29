//! cargo run --release --example light_check -- [--direct-only] [target/lights.png]
use std::{fs::File, sync::mpsc};
use tide3d::{
    Frame, Geometry, Instance, Lighting, Mat4, PerspectiveCamera, PointLight, SpotLight,
    StandardMaterial, SunLight, Texture, Vec3, driven::DrivenRenderer, wgpu as gpu,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIZE: gpu::Extent3d = gpu::Extent3d {
    width: 1152,
    height: 576,
    depth_or_array_layers: 1,
};
const FORMAT: gpu::TextureFormat = gpu::TextureFormat::Rgba8Unorm;

struct Host {
    device: gpu::Device,
    queue: gpu::Queue,
    target: gpu::Texture,
}

impl Host {
    fn new(direct_only: bool) -> Result<Self> {
        let adapter =
            pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
        let limits = adapter.limits();
        let required_limits = if direct_only || !gpu::Limits::default().check_limits(&limits) {
            gpu::Limits::downlevel_webgl2_defaults()
                .using_resolution(limits.clone())
                .using_alignment(limits)
        } else {
            gpu::Limits::default()
        };
        let (device, queue) = pollster::block_on(adapter.request_device(&gpu::DeviceDescriptor {
            required_limits,
            ..Default::default()
        }))?;
        let target = device.create_texture(&gpu::TextureDescriptor {
            label: Some("lighting check"),
            size: SIZE,
            mip_level_count: 1,
            sample_count: 1,
            dimension: gpu::TextureDimension::D2,
            format: FORMAT,
            usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        Ok(Self {
            device,
            queue,
            target,
        })
    }

    fn capture(
        &self,
        renderer: &mut DrivenRenderer,
        camera: &PerspectiveCamera,
    ) -> Result<Vec<u8>> {
        let mut encoder = self.device.create_command_encoder(&Default::default());
        renderer.draw(
            Frame {
                device: &self.device,
                queue: &self.queue,
                encoder: &mut encoder,
                target: &self.target.create_view(&Default::default()),
                format: FORMAT,
                size: (SIZE.width, SIZE.height),
            },
            camera,
        );
        let readback = self.device.create_buffer(&gpu::BufferDescriptor {
            label: Some("lighting pixels"),
            size: u64::from(SIZE.width * SIZE.height * 4),
            usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        encoder.copy_texture_to_buffer(
            self.target.as_image_copy(),
            gpu::TexelCopyBufferInfo {
                buffer: &readback,
                layout: gpu::TexelCopyBufferLayout {
                    bytes_per_row: Some(SIZE.width * 4),
                    ..Default::default()
                },
            },
            SIZE,
        );
        self.queue.submit([encoder.finish()]);
        let (tx, rx) = mpsc::channel();
        let slice = readback.slice(..);
        slice.map_async(gpu::MapMode::Read, move |result| tx.send(result).unwrap());
        self.device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let pixels = slice.get_mapped_range()?.to_vec();
        readback.unmap();
        Ok(pixels)
    }
}

fn differences(a: &[u8], b: &[u8]) -> usize {
    a.as_chunks::<4>()
        .0
        .iter()
        .zip(b.as_chunks::<4>().0)
        .filter(|(x, y)| x != y)
        .count()
}

fn check_map(host: &Host) -> Result<()> {
    let mut renderer = DrivenRenderer::new(&host.device);
    let mut plane = Geometry::Plane.mesh();
    let colors = [
        [224, 53, 44, 255],
        [15, 175, 79, 255],
        [31, 87, 213, 255],
        [128, 128, 128, 255],
    ];
    plane.material.texture = Some(
        Texture {
            width: 2,
            height: 2,
            rgba: colors.concat(),
        }
        .into(),
    );
    let upload = |r: &mut DrivenRenderer, mesh| {
        r.upload(&host.device, &host.queue, Geometry::Plane, mesh, mesh)
    };
    upload(&mut renderer, &plane)?;
    let mut invalid = plane.clone();
    invalid.material.texture = Some(
        Texture {
            width: 2,
            height: 2,
            rgba: vec![255; 12],
        }
        .into(),
    );
    assert!(upload(&mut renderer, &invalid).is_err());
    let camera = PerspectiveCamera::new(90., 0.1, 10.).at(0., 0., 1.);
    let quad = Instance {
        matrix: Mat4::from_scale(Vec3::new(4., 2., 1.)).to_cols_array(),
        color: [255, 255, 255, 254],
    };
    renderer.sync(&host.device, &host.queue, Geometry::Plane, &[quad])?;
    let mut materials = [StandardMaterial::new(); 255];
    materials[254] = StandardMaterial::new().unlit();
    renderer.set_lighting(&host.queue, &Lighting::dark(), &materials)?;
    let pixels = host.capture(&mut renderer, &camera)?;
    for (i, color) in colors.iter().enumerate() {
        let x = (2 * (i % 2) + 1) * SIZE.width as usize / 4;
        let y = (2 * (i / 2) + 1) * SIZE.height as usize / 4;
        let start = (y * SIZE.width as usize + x) * 4;
        let sample = &pixels[start..start + 4];
        assert!(
            sample.iter().zip(color).all(|(s, c)| s.abs_diff(*c) <= 3),
            "UV {i}: {sample:?} vs {color:?}"
        );
    }
    renderer.set_gpu_driven(false);
    assert_eq!(
        differences(&pixels, &host.capture(&mut renderer, &camera)?),
        0
    );
    // Dropping a scene's table restores all unused slots to a lit dielectric.
    renderer.set_lighting(&host.queue, &Lighting::dark(), &[])?;
    assert!(differences(&pixels, &host.capture(&mut renderer, &camera)?) > 500_000);
    Ok(())
}

// A 4x2 plane fills the view. At z=2 the cone radius is one world unit.
fn check_spot(host: &Host) -> Result<[u8; 4]> {
    let mut renderer = DrivenRenderer::new(&host.device);
    let plane = Geometry::Plane.mesh();
    renderer.upload(&host.device, &host.queue, Geometry::Plane, &plane, &plane)?;
    renderer.sync(
        &host.device,
        &host.queue,
        Geometry::Plane,
        &[Instance {
            matrix: Mat4::from_scale(Vec3::new(4., 2., 1.)).to_cols_array(),
            color: [255, 255, 255, 0],
        }],
    )?;
    let camera = PerspectiveCamera::new(90., 0.1, 10.).at(0., 0., 1.);
    let materials = [StandardMaterial::new().lambert()];
    let mut sample = |scene: &Lighting| -> Result<[u8; 4]> {
        renderer.set_lighting(&host.queue, scene, &materials)?;
        let image = host.capture(&mut renderer, &camera)?;
        // Sample red at x = -1.25, 0, 0.75 and 1.25.
        Ok([216, 576, 792, 936].map(|x| image[(288 * SIZE.width as usize + x) * 4]))
    };
    let mut scene = Lighting::dark();
    let dark = sample(&scene)?;
    let angle = 0.5_f32.atan();
    let beam = SpotLight::new(0xff0000, 5.).at(0., 0., 2.).cone(angle, 0.5);
    scene.spots.push(beam);
    let soft = sample(&scene)?;
    assert_eq!([soft[0], soft[3]], [dark[0], dark[3]]);
    assert!(soft[1] > soft[2] && soft[2] > dark[2]);
    scene.spots[0] = beam.cone(angle, 0.);
    let hard = sample(&scene)?;
    assert_eq!(soft[1], hard[1]);
    assert!(hard[2] > soft[2]);
    scene.spots[0] = beam.target(1.25, 0., 0.);
    let turned = sample(&scene)?;
    assert!(turned[3] > soft[3] && turned[1] == dark[1]);
    scene.spots[0] = beam.range(2.);
    assert_eq!(sample(&scene)?, dark);
    scene.spots[0] = beam.decay(1.);
    assert!(sample(&scene)?[1] > soft[1]);
    scene.spots.clear();
    scene
        .points
        .push(PointLight::new(0xff0000, 5.).at(0., 0., 2.));
    let point = sample(&scene)?;
    assert!(point[0] > soft[0] && point[3] > soft[3]);
    Ok(soft)
}

fn main() -> Result<()> {
    let direct_only = std::env::args().any(|arg| arg == "--direct-only");
    let host = Host::new(direct_only)?;
    check_map(&host)?;
    let spot_samples = check_spot(&host)?;
    let mut renderer = DrivenRenderer::new(&host.device);
    let gpu = renderer.gpu_driven();
    assert!(!direct_only || !gpu);
    renderer.set_lod_pixels(0.);
    renderer.set_background(0x0b1122);
    let camera = PerspectiveCamera::new(28., 0.1, 100.).at(0., 0., 6.);
    let mut materials = [
        StandardMaterial::new()
            .color(0xffb36a)
            .metallic(1.)
            .roughness(0.17),
        StandardMaterial::new().color(0xf86351).roughness(0.28),
        StandardMaterial::new()
            .color(0x42dfc4)
            .metallic(0.24)
            .roughness(0.36),
        StandardMaterial::new()
            .color(0x808afa)
            .metallic(0.6)
            .roughness(0.48),
    ];
    for (geometry, y) in [(Geometry::Sphere, 0.59), (Geometry::Torus, -0.59)] {
        renderer.upload(
            &host.device,
            &host.queue,
            geometry,
            &geometry.mesh(),
            &geometry.lod(),
        )?;
        let row = [0u8, 1, 2, 3, 255].map(|slot| {
            let i = usize::from(slot).min(4) as f32;
            let rotation = if geometry == Geometry::Torus {
                Mat4::from_rotation_y(-0.44) * Mat4::from_rotation_x(0.32)
            } else {
                Mat4::IDENTITY
            };
            Instance {
                matrix: (Mat4::from_translation(Vec3::new((i - 2.) * 1.15, y, 0.)) * rotation)
                    .to_cols_array(),
                color: [255, 255, 255, slot],
            }
        });
        renderer.sync(&host.device, &host.queue, geometry, &row)?;
    }
    assert_eq!(renderer.stats().draw_calls, 2);
    let mut lights = Lighting {
        sun: SunLight::new(0xfff5e3, 3.7).from(-0.65, 0.94, 0.77),
        ..Default::default()
    };
    let q = &host.queue;
    renderer.set_lighting(q, &lights, &materials)?;
    let sun = host.capture(&mut renderer, &camera)?;
    lights
        .points
        .push(PointLight::new(0x4fcfff, 34.).at(2.4, 1.4, -1.).range(6.));
    lights.points.push(
        PointLight::new(0xff7359, 12.)
            .at(-2.1, -1.5, -0.8)
            .range(4.),
    );
    let light_bytes = renderer.set_lighting(q, &lights, &materials)?;
    assert_eq!(light_bytes, 304);
    let lit = host.capture(&mut renderer, &camera)?;
    let affected = differences(&sun, &lit);
    assert!(affected > 5000, "point lights must affect the image");
    assert_eq!(renderer.set_lighting(q, &lights, &materials)?, 0);
    renderer.set_gpu_driven(false);
    let direct = host.capture(&mut renderer, &camera)?;
    let delta = differences(&direct, &lit);
    assert_eq!(
        delta, 0,
        "direct and indirect full-detail images must agree"
    );

    let mut invalid = materials;
    invalid[0].metallic = f32::NAN;
    assert!(
        renderer
            .set_lighting(q, &Lighting::dark(), &invalid)
            .is_err()
    );
    assert_eq!(renderer.set_lighting(q, &lights, &materials)?, 0);
    assert_eq!(
        differences(&direct, &host.capture(&mut renderer, &camera)?),
        0
    );
    renderer.set_lighting(q, &Lighting::dark(), &materials)?;
    let dark = host.capture(&mut renderer, &camera)?;
    assert!(differences(&dark, &lit) > 120_000);
    materials[1] = materials[1].emissive(0xff5731, 1.4);
    let material_bytes = renderer.set_lighting(q, &Lighting::dark(), &materials)?;
    assert_eq!(material_bytes, 48);
    assert!(differences(&dark, &host.capture(&mut renderer, &camera)?) > 20_000);
    assert_eq!(renderer.stats().draw_calls, 2);
    if let Some(path) = std::env::args_os()
        .skip(1)
        .find(|arg| arg != "--direct-only")
    {
        let mut png = png::Encoder::new(File::create(path)?, SIZE.width, SIZE.height);
        png.set_color(png::ColorType::Rgba);
        png.set_depth(png::BitDepth::Eight);
        png.write_header()?.write_image_data(&lit)?;
    }
    println!(
        "{}",
        serde_json::json!({
            "adapter":host.device.adapter_info().name, "gpu_driven":gpu, "draws":2, "instances":10,
            "point_light_pixels":affected, "changed_pixels_full_detail":delta,
            "material_bytes":material_bytes, "light_bytes":light_bytes, "unchanged_bytes":0,
            "texture_samples":4, "spot_red_samples":spot_samples
        })
    );
    Ok(())
}
