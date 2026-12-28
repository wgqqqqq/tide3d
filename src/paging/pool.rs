use super::{Cell, Detail, FloatingOrigin, PageKey};
use crate::{
    assets::{AssetStream, Resident},
    wgpu as gpu,
};
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Weak},
};

/// Limits for one vertex or index pool. All byte counts are multiples of four.
/// Reserve one extra slot in gpu_bytes for atomic page replacement.
#[derive(Clone, Copy, Debug)]
pub struct PageBudget {
    pub gpu_bytes: usize,
    pub page_bytes: usize,
    pub upload_bytes: usize,
}

impl PageBudget {
    fn capacity(self, max: u64) -> Result<usize, &'static str> {
        if self.gpu_bytes as u64 > max
            || [self.page_bytes, self.upload_bytes, self.gpu_bytes]
                .iter()
                .any(|&x| x == 0 || !x.is_multiple_of(4))
            || self.gpu_bytes / self.page_bytes < 2
        {
            return Err(
                "expected positive aligned budgets, at least two slots and a supported buffer size",
            );
        }
        Ok(self.gpu_bytes / self.page_bytes - 1)
    }
}

/// Work recorded by one upload. Counts include both detail levels.
#[derive(Default, Debug, Clone, Copy)]
pub struct PageFrame {
    pub uploaded_bytes: usize,
    pub published: usize,
    pub evicted: usize,
    pub resident: usize,
    /// Bytes staged for the next page, still invisible.
    pub partial_bytes: usize,
    /// Requested keys outside the GPU capacity.
    pub skipped: usize,
    /// Invalid ready payloads (empty, oversized or not four-byte aligned).
    pub rejected: usize,
    /// A revision change or higher-priority key interrupted a partial write.
    pub discarded: bool,
}

type Source = AssetStream<Vec<u8>, PageKey>;
type Version = Weak<Resident<Vec<u8>>>;

struct Page {
    slot: usize,
    len: usize,
    version: Version,
}
struct Partial {
    key: PageKey,
    version: Version,
    written: usize,
}

struct Table {
    capacity: usize,
    budget: PageBudget,
    active: Vec<PageKey>,
    ready: HashMap<PageKey, Page>,
    free: Vec<usize>,
    next: usize,
    spare: usize,
    pending: Option<Partial>,
}

impl Table {
    fn new(budget: PageBudget, max: u64) -> Result<Self, &'static str> {
        Ok(Self {
            capacity: budget.capacity(max)?,
            budget,
            active: vec![],
            ready: HashMap::new(),
            free: vec![],
            next: 1,
            spare: 0,
            pending: None,
        })
    }

    fn page(&self, cell: Cell) -> Option<(Detail, &Page)> {
        [Detail::Fine, Detail::Coarse]
            .into_iter()
            .find_map(|detail| {
                self.ready
                    .get(&PageKey { cell, detail })
                    .map(|p| (detail, p))
            })
    }

    fn upload(
        &mut self,
        view: &FloatingOrigin,
        stream: &Source,
        write: impl FnMut(usize, &[u8]),
    ) -> PageFrame {
        self.upload_keys(view.pages(), stream, false, write)
    }

    fn upload_keys(
        &mut self,
        demand: &[PageKey],
        stream: &Source,
        scoped: bool,
        mut write: impl FnMut(usize, &[u8]),
    ) -> PageFrame {
        let mut stats = PageFrame::default();
        let wanted = &demand[..demand.len().min(self.capacity)];
        stats.skipped = demand.len() - wanted.len();
        if self.active != wanted {
            self.active.clear();
            self.active.extend_from_slice(wanted);
            let keep: HashSet<_> = wanted.iter().copied().collect();
            self.ready.retain(|k, p| {
                if keep.contains(k) {
                    true
                } else {
                    self.free.push(p.slot);
                    stats.evicted += 1;
                    false
                }
            });
        }
        // A region might leave and return between two GPU frames. Matching
        // coordinates alone must never resurrect an earlier region's payload.
        // A scoped stream only retries failed loads, so no live replacement
        // relies on a previous page. Plain upload keeps its atomic fallback.
        if scoped {
            self.ready.retain(|key, page| {
                if stream
                    .get(key)
                    .is_some_and(|data| page.version.ptr_eq(&Arc::downgrade(&data)))
                {
                    true
                } else {
                    stats.evicted += 1;
                    self.free.push(page.slot);
                    false
                }
            });
        }
        // A weak identity distinguishes revisions even when a reader retains
        // an earlier snapshot. No worker owns a GPU slot or writes the queue.
        let mut partial = self.pending.take();
        for &key in wanted {
            let Some(data) = stream.get(&key) else {
                continue;
            };
            let version = Arc::downgrade(&data);
            if self
                .ready
                .get(&key)
                .is_some_and(|p| p.version.ptr_eq(&version))
            {
                continue;
            }
            let len = data.len();
            if len == 0 || len > self.budget.page_bytes || !len.is_multiple_of(4) {
                stats.rejected += 1;
                continue;
            }
            let start = if partial
                .as_ref()
                .is_some_and(|p| p.key == key && p.version.ptr_eq(&version))
            {
                partial.take().unwrap().written
            } else {
                stats.discarded |= partial.take().is_some();
                0
            };
            let bytes = (len - start).min(self.budget.upload_bytes - stats.uploaded_bytes);
            let end = start + bytes;
            write(
                self.spare * self.budget.page_bytes + start,
                &data[start..end],
            );
            stats.uploaded_bytes += bytes;
            if end < len {
                self.pending = Some(Partial {
                    key,
                    version,
                    written: end,
                });
                stats.partial_bytes = end;
                break;
            }
            // Commit the complete spare and rotate an old or free slot into
            // its place. Nothing in the active draw list refers to the spare.
            let old = self.ready.insert(
                key,
                Page {
                    slot: self.spare,
                    len,
                    version,
                },
            );
            self.spare = old
                .map(|p| p.slot)
                .or_else(|| self.free.pop())
                .unwrap_or_else(|| {
                    self.next += 1;
                    self.next - 1
                });
            debug_assert!(self.spare <= self.capacity);
            stats.published += 1;
            if stats.uploaded_bytes == self.budget.upload_bytes {
                break;
            }
        }
        stats.discarded |= partial.is_some();
        stats.resident = self.ready.len();
        stats
    }
}

/// One persistent GPU allocation for local-space binary vertex or index pages.
/// Update the CPU demand after crossing a cell. Call upload once per frame,
/// then draw from the returned slices. Submit before the next upload.
pub struct PagePool {
    buffer: gpu::Buffer,
    table: Table,
}

impl PagePool {
    pub fn new(device: &gpu::Device, budget: PageBudget) -> Result<Self, &'static str> {
        let table = Table::new(budget, device.limits().max_buffer_size)?;
        let buffer = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("Tide3D cell pages"),
            size: ((table.capacity + 1) * budget.page_bytes) as u64,
            usage: gpu::BufferUsages::VERTEX
                | gpu::BufferUsages::INDEX
                | gpu::BufferUsages::COPY_DST
                | gpu::BufferUsages::COPY_SRC,
            mapped_at_creation: false,
        });
        Ok(Self { buffer, table })
    }
    pub fn capacity(&self) -> usize {
        self.table.capacity
    }
    pub fn allocated_bytes(&self) -> u64 {
        self.buffer.size()
    }

    /// Cold cells remain absent. Coarse pages stay available during fine uploads.
    /// Budget changes and device replacement require constructing a fresh pool.
    pub fn upload(
        &mut self,
        queue: &gpu::Queue,
        view: &FloatingOrigin,
        stream: &Source,
    ) -> PageFrame {
        self.table.upload(view, stream, |offset, data| {
            queue.write_buffer(&self.buffer, offset as u64, data)
        })
    }

    pub(super) fn upload_regions(
        &mut self,
        queue: &gpu::Queue,
        demand: &[PageKey],
        stream: &Source,
    ) -> PageFrame {
        self.table
            .upload_keys(demand, stream, true, |offset, data| {
                queue.write_buffer(&self.buffer, offset as u64, data)
            })
    }

    /// Shared vertex and index storage. Resolve ranges again after every upload.
    pub fn buffer(&self) -> &gpu::Buffer {
        &self.buffer
    }

    /// Exact byte range of a published representation. Partial uploads are hidden.
    pub fn range(&self, key: PageKey) -> Option<std::ops::Range<u64>> {
        let page = self.table.ready.get(&key)?;
        let start = page.slot * self.table.budget.page_bytes;
        Some(start as u64..(start + page.len) as u64)
    }

    /// Resolve the best complete page in this view. Obtain a fresh slice
    /// each frame, since publication and eviction can move pages.
    pub fn page(&self, cell: Cell) -> Option<(Detail, gpu::BufferSlice<'_>)> {
        let (detail, page) = self.table.page(cell)?;
        let offset = page.slot * self.table.budget.page_bytes;
        Some((
            detail,
            self.buffer.slice(offset as u64..(offset + page.len) as u64),
        ))
    }
}

#[cfg(test)]
mod tests;
