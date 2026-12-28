//! cargo tide bench paging
//! Validate the actual page vertices on the GPU with color-coded diagnostic tiles.
use serde_json::{Value, json};
use std::sync::mpsc;
use tide3d::{
    assets::AssetStream,
    paging::{Detail, FloatingOrigin, PageBudget, PageKey, PagePool},
    wgpu as gpu,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIDE: u32 = 192;
const FORMAT: gpu::TextureFormat = gpu::TextureFormat::Rgba8Unorm;
const HOME: [f64; 3] = [1_000_000_000.125, 5., -1_000_000_000.125];

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct Vertex {
    position: [f32; 2],
    color: [u8; 4],
}

const COARSE: usize = 6 * size_of::<Vertex>();
const FINE: usize = 4 * COARSE;
const BUDGET: PageBudget = PageBudget {
    gpu_bytes: 11 * FINE,
    page_bytes: FINE,
    upload_bytes: 3 * COARSE,
};

type Source = AssetStream<Vec<u8>, PageKey>;

fn color(key: PageKey) -> [u8; 4] {
    [
        key.cell.x as u8,
        key.cell.z as u8,
        if key.detail == Detail::Fine { 255 } else { 80 },
        255,
    ]
}

fn generate(key: PageKey) -> Vec<u8> {
    let n = if key.detail == Detail::Fine { 2 } else { 1 };
    let mut vertices = Vec::new();
    for x in 0..n {
        for y in 0..n {
            for (a, b) in [(0, 0), (1, 0), (1, 1), (0, 0), (1, 1), (0, 1)] {
                let xy = [x + a, y + b].map(|i| -1. + 2. * i as f32 / n as f32);
                vertices.push(Vertex {
                    position: xy,
                    color: color(key),
                });
            }
        }
    }
    bytemuck::cast_slice(&vertices).to_vec()
}

fn plan(stream: &mut Source, view: &FloatingOrigin) -> Result<()> {
    stream.plan(view.pages().iter().map(|&k| {
        (
            k,
            if k.detail == Detail::Fine {
                FINE
            } else {
                COARSE
            },
        )
    }))?;
    Ok(())
}

fn complete(stream: &mut Source) {
    while let Some(job) = stream.next_job() {
        let bytes = generate(*job.key());
        assert!(job.complete(Ok(bytes)));
    }
}

struct Host {
    device: gpu::Device,
    queue: gpu::Queue,
    pipeline: gpu::RenderPipeline,
    image: gpu::Texture,
    target: gpu::TextureView,
    readback: gpu::Buffer,
}

impl Host {
    fn new(adapter: &gpu::Adapter) -> Result<Self> {
        let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
        let shader = device.create_shader_module(gpu::ShaderModuleDescriptor {
            label: Some("GPU page verification"),
            source: gpu::ShaderSource::Wgsl(
                "
struct Output { @builtin(position) p:vec4f, @location(0) color:vec4f }
@vertex fn vertex(@location(0) p:vec2f,@location(1) color:vec4f)->Output{
    return Output(vec4f(p,0.,1.),color);
}
@fragment fn fragment(v:Output)->@location(0) vec4f {return v.color;}"
                    .into(),
            ),
        });
        let pipeline = device.create_render_pipeline(&gpu::RenderPipelineDescriptor {
            label: Some("Page diagnostic"),
            layout: None,
            vertex: gpu::VertexState {
                module: &shader,
                entry_point: Some("vertex"),
                compilation_options: Default::default(),
                buffers: &[Some(gpu::VertexBufferLayout {
                    array_stride: size_of::<Vertex>() as u64,
                    step_mode: gpu::VertexStepMode::Vertex,
                    attributes: &gpu::vertex_attr_array![0=>Float32x2,1=>Unorm8x4],
                })],
            },
            fragment: Some(gpu::FragmentState {
                module: &shader,
                entry_point: Some("fragment"),
                compilation_options: Default::default(),
                targets: &[Some(gpu::ColorTargetState::from(FORMAT))],
            }),
            primitive: Default::default(),
            multisample: Default::default(),
            depth_stencil: None,
            multiview_mask: None,
            cache: None,
        });
        let image = device.create_texture(&gpu::TextureDescriptor {
            label: Some("Cell coverage"),
            size: gpu::Extent3d {
                width: SIDE,
                height: SIDE,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: gpu::TextureDimension::D2,
            format: FORMAT,
            usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let target = image.create_view(&Default::default());
        let readback = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("Coverage readback"),
            size: u64::from(SIDE * SIDE * 4),
            usage: gpu::BufferUsages::MAP_READ | gpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        Ok(Self {
            device,
            queue,
            pipeline,
            image,
            target,
            readback,
        })
    }

    fn verify(
        &self,
        pool: &PagePool,
        view: &FloatingOrigin,
        covered: usize,
        fine_center: bool,
    ) -> Result<()> {
        let mut encoder = self.device.create_command_encoder(&Default::default());
        let mut expected = [[0; 4]; 9];
        {
            let mut pass = encoder.begin_render_pass(&gpu::RenderPassDescriptor {
                label: Some("Paint resident slices"),
                color_attachments: &[Some(gpu::RenderPassColorAttachment {
                    view: &self.target,
                    resolve_target: None,
                    depth_slice: None,
                    ops: gpu::Operations {
                        load: gpu::LoadOp::Clear(gpu::Color::TRANSPARENT),
                        store: gpu::StoreOp::Store,
                    },
                })],
                ..Default::default()
            });
            pass.set_pipeline(&self.pipeline);
            for (i, &cell) in view.cells().iter().enumerate() {
                let x = cell.x - view.center().x + 1;
                let z = cell.z - view.center().z + 1;
                if i >= covered {
                    assert!(pool.page(cell).is_none());
                    continue;
                }
                let (detail, slice) = pool.page(cell).ok_or("missing resident cell")?;
                let fine = fine_center && i == 0;
                assert_eq!(detail == Detail::Fine, fine);
                let vertices = if fine { 24 } else { 6 };
                assert_eq!(
                    slice.size(),
                    u64::from(vertices) * size_of::<Vertex>() as u64
                );
                pass.set_viewport(x as f32 * 64., z as f32 * 64., 64., 64., 0., 1.);
                pass.set_vertex_buffer(0, slice);
                pass.draw(0..vertices, 0..1);
                expected[(z * 3 + x) as usize] = color(PageKey { cell, detail });
            }
        }
        encoder.copy_texture_to_buffer(
            self.image.as_image_copy(),
            gpu::TexelCopyBufferInfo {
                buffer: &self.readback,
                layout: gpu::TexelCopyBufferLayout {
                    bytes_per_row: Some(4 * SIDE),
                    ..Default::default()
                },
            },
            self.image.size(),
        );
        self.queue.submit([encoder.finish()]);
        let slice = self.readback.slice(..);
        let (tx, rx) = mpsc::channel();
        slice.map_async(gpu::MapMode::Read, move |r| tx.send(r).unwrap());
        self.device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        {
            let pixels = slice.get_mapped_range()?;
            for (i, p) in pixels.as_chunks::<4>().0.iter().enumerate() {
                let x = i % SIDE as usize / 64;
                let y = i / SIDE as usize / 64;
                assert_eq!(*p, expected[y * 3 + x], "unexpected GPU tile at {x},{y}");
            }
        }
        self.readback.unmap();
        Ok(())
    }
}

fn main() -> Result<()> {
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let info = adapter.get_info();
    let host = Host::new(&adapter)?;
    let mut view = FloatingOrigin::new(16., 1, 0)?;
    view.update(HOME)?;
    let local = view.local(HOME);
    assert_eq!(view.absolute(local), HOME);
    let mut stream = Source::new(9 * COARSE + FINE, Vec::len);
    let mut pool = PagePool::new(&host.device, BUDGET)?;
    assert_eq!(pool.allocated_bytes(), BUDGET.gpu_bytes as u64);
    let mut frames: Vec<Value> = vec![];
    let mut check = |action: &str,
                     view: &FloatingOrigin,
                     stream: &Source,
                     coverage: usize,
                     fine: bool,
                     bytes: usize|
     -> Result<_> {
        let f = pool.upload(&host.queue, view, stream);
        assert_eq!(f.uploaded_bytes, bytes);
        assert!(bytes <= BUDGET.upload_bytes && f.resident <= pool.capacity());
        assert_eq!((f.rejected, f.skipped), (0, 0));
        host.verify(&pool, view, coverage, fine)?;
        frames.push(json!({"action":action,"uploaded":bytes,"resident":f.resident,"partial":f.partial_bytes,"published":f.published,"evicted":f.evicted,"fineCenter":fine,"coverage":coverage,"discarded":f.discarded}));
        Ok(f)
    };
    plan(&mut stream, &view)?;
    complete(&mut stream);
    for count in [3, 6, 9] {
        check("arrive", &view, &stream, count, false, 3 * COARSE)?;
    }
    check("refine", &view, &stream, 9, false, 3 * COARSE)?;
    check("refine", &view, &stream, 9, true, COARSE)?;
    check("still", &view, &stream, 9, true, 0)?;

    let mut east = HOME;
    east[0] += 16.;
    view.update(east)?;
    plan(&mut stream, &view)?;
    complete(&mut stream);
    assert_eq!(
        check("east", &view, &stream, 9, false, 3 * COARSE)?.evicted,
        4
    );
    check("refine", &view, &stream, 9, false, 3 * COARSE)?;
    check("refine", &view, &stream, 9, true, COARSE)?;

    // A replacement can be staged without disturbing the visible revision.
    assert!(stream.reload(view.pages().last().unwrap()));
    complete(&mut stream);
    assert_eq!(
        check("replace", &view, &stream, 9, true, 3 * COARSE)?.published,
        0
    );
    view.update([0.; 3])?;
    plan(&mut stream, &view)?;
    let delayed = stream.next_job().unwrap();
    let jump = check("jump", &view, &stream, 0, false, 0)?;
    assert!(jump.discarded && jump.evicted == 10);

    view.update(HOME)?;
    plan(&mut stream, &view)?;
    let stale = generate(*delayed.key());
    assert!(!delayed.complete(Ok(stale)));
    complete(&mut stream);
    for count in [3, 6, 9] {
        check("return", &view, &stream, count, false, 3 * COARSE)?;
    }
    check("refine", &view, &stream, 9, false, 3 * COARSE)?;
    check("refine", &view, &stream, 9, true, COARSE)?;
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "adapter":info.name,"backend":format!("{:?}",info.backend),
            "worldPosition":HOME,"localPosition":local.to_array(),"cellSize":16,
            "gpuBufferBytes":pool.allocated_bytes(),"uploadBytesPerFrame":BUDGET.upload_bytes,
            "cpuReservedBytes":stream.stats().reserved_bytes,"slots":pool.capacity(),"slotBytes":FINE,
            "lateTicketRejected":true,"pixelsVerified":frames.len()*SIDE as usize*SIDE as usize,"differentPixels":0,
            "frames":frames
        }))?
    );
    Ok(())
}
