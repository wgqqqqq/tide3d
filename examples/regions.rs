//! Replay cell lifetimes, including a teleport and return between GPU frames.
//! cargo run --release --locked --example regions
use serde_json::json;
use std::sync::{Arc, mpsc};
use tide3d::{
    paging::{Detail, PageBudget, PageFrame, PageKey, PagePool, Regions},
    prelude::*,
    wgpu as gpu,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const HOME: [f64; 3] = [1_000_000_000.25, 3., -1_000_000_000.25];
const BUDGET: PageBudget = PageBudget {
    gpu_bytes: 176,
    page_bytes: 16,
    upload_bytes: 20,
};

fn payload(key: PageKey, revision: u32) -> Vec<u8> {
    let values = [
        key.cell.x as u32,
        key.cell.z as u32,
        u32::from(key.detail == Detail::Fine),
        revision,
    ];
    bytemuck::bytes_of(&values).to_vec()
}

fn load(regions: &mut Regions, revision: u32) {
    while let Some(job) = regions.next_job() {
        let bytes = payload(*job.key(), revision);
        assert!(job.complete(Ok(bytes)));
    }
}

struct Probe {
    device: gpu::Device,
    queue: gpu::Queue,
    pool: PagePool,
    readback: gpu::Buffer,
    frames: usize,
    checked: usize,
    peak: usize,
}

impl Probe {
    fn new(adapter: &gpu::Adapter) -> Result<Self> {
        let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
        let pool = PagePool::new(&device, BUDGET)?;
        let readback = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("region page readback"),
            size: pool.allocated_bytes(),
            usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        Ok(Self {
            device,
            queue,
            pool,
            readback,
            frames: 0,
            checked: 0,
            peak: 0,
        })
    }

    fn verify(&mut self, regions: &Regions) -> Result<PageFrame> {
        let frame = regions.upload(&mut self.pool, &self.queue);
        self.frames += 1;
        self.peak = self.peak.max(frame.uploaded_bytes);
        assert!(frame.uploaded_bytes <= BUDGET.upload_bytes);
        let mut encoder = self.device.create_command_encoder(&Default::default());
        encoder.copy_buffer_to_buffer(
            self.pool.buffer(),
            0,
            &self.readback,
            0,
            self.pool.allocated_bytes(),
        );
        self.queue.submit([encoder.finish()]);
        let slice = self.readback.slice(..);
        let (tx, rx) = mpsc::channel();
        slice.map_async(gpu::MapMode::Read, move |result| tx.send(result).unwrap());
        self.device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let bytes = slice.get_mapped_range()?;
        let mut live = 0;
        for &key in regions.view().pages() {
            if let Some(range) = self.pool.range(key) {
                let expected = regions.stream().get(&key).expect("orphan GPU page");
                assert_eq!(
                    &bytes[range.start as usize..range.end as usize],
                    expected.as_slice()
                );
                live += 1;
            }
        }
        assert_eq!(live, frame.resident);
        self.checked += live;
        drop(bytes);
        self.readback.unmap();
        Ok(frame)
    }
}

fn main() -> Result<()> {
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let info = adapter.get_info();
    let mut gpu = Probe::new(&adapter)?;
    let mut app = App::new();
    let mut regions = Regions::new(16., 1, 0)?
        .with_instances(Geometry::Box, 16, |_, i| {
            Instance::new(0x67975e)
                .at((i % 4) as f32 * 4. + 2., -0.5, (i / 4) as f32 * 4. + 2.)
                .scale(4., 1., 4.)
        })
        .with_pages(BUDGET.page_bytes)?;

    let arrive = regions.update(&mut app, HOME)?;
    let home = arrive.entered[0];
    let actor = regions.spawn(home, Vec3::X).unwrap();
    let resource = Arc::new(42);
    regions.world_mut().insert(home.root, resource.clone());
    regions.world_mut().insert(actor, resource.clone());

    for _ in 0..9 {
        let job = regions.next_job().unwrap();
        let key = *job.key();
        assert!(job.complete(Ok(payload(key, 1))));
    }
    let late = regions.next_job().unwrap();
    let key = regions.view().pages()[0];
    let held = regions.stream().get(&key).unwrap();
    let start = gpu.verify(&regions)?;
    assert_eq!((start.resident, start.partial_bytes), (1, 4));
    assert_eq!(gpu.pool.page(home.cell).unwrap().0, Detail::Coarse);

    // No draw or upload between the outward and return trips.
    let far = regions.update(&mut app, [-HOME[0], 3., -HOME[2]])?;
    let back = regions.update(&mut app, HOME)?;
    assert_eq!((far.reused, back.reused), (9, 9));
    assert_ne!(regions.region(home.cell), Some(home));
    assert!(regions.world().position(actor).is_none());
    assert!(regions.instances(&mut app, home).is_none());
    assert_eq!(Arc::strong_count(&resource), 1);
    assert!(!late.complete(Ok(vec![255; 16])));
    let recycled = gpu.verify(&regions)?;
    assert!(recycled.discarded);
    assert_eq!(recycled.resident, 0);
    assert!(gpu.pool.range(key).is_none());
    let retired = regions.stream().stats().retired_bytes;
    assert_eq!(retired, held.bytes());
    drop(held);
    assert_eq!(regions.stream().stats().retired_bytes, 0);

    load(&mut regions, 2);
    for _ in 0..8 {
        gpu.verify(&regions)?;
    }
    assert_eq!(gpu.pool.page(home.cell).unwrap().0, Detail::Fine);
    let anchor = regions.region(home.cell).unwrap();
    let follower = regions.spawn(anchor, Vec3::X).unwrap();
    let mut reused = 0;
    for i in 0..64 {
        let mut eye = HOME;
        eye[0] += if i % 2 == 0 { 16. } else { 0. };
        let step = regions.update(&mut app, eye)?;
        assert_eq!((step.reused, step.retained), (3, 6));
        reused += step.reused;
        assert_eq!(regions.region(home.cell), Some(anchor));
        let p = regions.world().position(follower).unwrap();
        assert_eq!(p, regions.view().cell_origin(home.cell) + Vec3::X);
        assert_eq!(regions.active().count(), 9);
        assert_eq!(regions.world().query::<Cell>().len(), 9);
        assert_eq!(app.scene.instances().len(), 144);
        load(&mut regions, 3 + i);
        assert_eq!(regions.stream().stats().resident_bytes, 160);
        gpu.verify(&regions)?;
    }
    let instance_count = app.scene.instances().len();
    let cpu = regions.stream().stats();
    regions.clear(&mut app)?;
    let end = gpu.verify(&regions)?;
    assert_eq!(end.resident, 0);
    assert!(regions.world().position(follower).is_none());
    assert!(app.scene.instances().is_empty());
    let remaining = regions.stream().stats().resident_bytes;
    assert_eq!(remaining, 0);
    let result = json!({
        "adapter":info.name,"backend":format!("{:?}",info.backend),
        "origin":HOME,"window_cells":arrive.entered.len(),"active_instances":instance_count,
        "teleport_reused_slots":[far.reused,back.reused],"edge_crossings":64,
        "edge_reused_slots":reused,"late_result_rejected":true,
        "partial_upload_discarded":recycled.discarded,"external_snapshot_bytes":retired,
        "reserved_bytes":cpu.reserved_bytes,"allocated_gpu_bytes":gpu.pool.allocated_bytes(),
        "peak_upload_bytes":gpu.peak,"submitted_frames":gpu.frames,
        "verified_gpu_pages":gpu.checked,"wrong_payloads":0,
        "after_clear":{"cpu_bytes":remaining,"published_pages":end.resident,
            "visible_instances":app.scene.instances().len(),"active_regions":regions.active().count()}
    });
    println!("{}", serde_json::to_string_pretty(&result)?);
    Ok(())
}
