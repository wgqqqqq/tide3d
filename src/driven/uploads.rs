//! Host data published since this renderer's previous draw. These figures
//! describe payloads, not bus traffic or the memory allocated by the driver.
use super::{FrameGraph, SyncStats, gpu};

#[derive(Default)]
pub(crate) struct Writes {
    pub bytes: usize,
    pub count: usize,
}

impl Writes {
    pub fn record(&mut self, bytes: usize) {
        self.bytes += bytes;
        self.count += 1;
    }

    pub fn write(&mut self, queue: &gpu::Queue, buffer: &gpu::Buffer, offset: u64, bytes: &[u8]) {
        queue.write_buffer(buffer, offset, bytes);
        self.record(bytes.len());
    }
}

#[derive(Default)]
pub(super) struct Pending {
    pub geometry: Writes,
    pub instances: SyncStats,
    pub lighting: Writes,
}

impl Pending {
    pub fn publish(&mut self, graph: &mut FrameGraph) {
        let uploads = std::mem::take(self);
        graph.geometry_bytes = uploads.geometry.bytes;
        graph.geometry_writes = uploads.geometry.count;
        graph.instance_bytes = uploads.instances.bytes;
        graph.instance_writes = uploads.instances.writes;
        graph.lighting_bytes = uploads.lighting.bytes;
        graph.lighting_writes = uploads.lighting.count;
    }
}
