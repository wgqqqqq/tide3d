//! Priority admission with a byte reservation per asset. Native decoding
//! and host-managed fetches use the same cache and publication checks.
use crate::{AssetCache, Handle, Request, Stats};
use std::{
    collections::{HashMap, VecDeque},
    hash::Hash,
    ops::Deref,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering::Relaxed},
    },
};

/// A read-only payload. Holding a snapshot across eviction or replacement
/// keeps its measured bytes visible in [StreamStats::retired_bytes].
pub struct Resident<T> {
    value: T,
    bytes: usize,
    live: Arc<AtomicUsize>,
}

impl<T> Resident<T> {
    fn new((value, bytes): (T, usize), live: &Arc<AtomicUsize>) -> Result<Self, String> {
        live.fetch_update(Relaxed, Relaxed, |n| n.checked_add(bytes))
            .map_err(|_| "total live payload exceeds addressable memory")?;
        Ok(Self {
            value,
            bytes,
            live: live.clone(),
        })
    }

    pub fn bytes(&self) -> usize {
        self.bytes
    }
}

impl<T> Deref for Resident<T> {
    type Target = T;
    fn deref(&self) -> &T {
        &self.value
    }
}

impl<T> Drop for Resident<T> {
    fn drop(&mut self) {
        self.live.fetch_sub(self.bytes, Relaxed);
    }
}

fn checked<T>(value: T, limit: usize, measure: fn(&T) -> usize) -> Result<(T, usize), String> {
    let bytes = measure(&value);
    if bytes > limit {
        Err(format!("asset payload {bytes} exceeds reservation {limit}"))
    } else {
        Ok((value, bytes))
    }
}

/// One host-driven request. Drop to cancel, or complete on the host after
/// a fetch or decode. Submit only current requests when work is expensive.
#[must_use]
pub struct StreamJob<T, K> {
    key: K,
    limit: usize,
    ticket: Request<Resident<T>>,
    measure: fn(&T) -> usize,
    live: Arc<AtomicUsize>,
}

impl<T, K> StreamJob<T, K> {
    pub fn key(&self) -> &K {
        &self.key
    }
    pub fn is_current(&self) -> bool {
        self.ticket.is_current()
    }

    /// True if the result, including a rejection, was current. Inspect
    /// [AssetStream::error] for a failed decode or an oversized payload.
    pub fn complete(self, result: Result<T, String>) -> bool {
        if !self.is_current() {
            return false;
        }
        let payload = result
            .and_then(|value| checked(value, self.limit, self.measure))
            .and_then(|data| Resident::new(data, &self.live));
        self.ticket.complete(payload)
    }
}

struct Slot<T> {
    limit: usize,
    handle: Handle<Resident<T>>,
    unsent: Option<Request<Resident<T>>>,
}

#[derive(Default, Debug, Clone, Copy)]
pub struct StreamStats {
    /// Includes pending, failed and warm assets.
    pub reserved_bytes: usize,
    /// Measured bytes of the current published versions, including warm ones.
    pub resident_bytes: usize,
    /// Superseded or evicted snapshots held by readers.
    pub retired_bytes: usize,
    /// Tickets that have not left the priority queue.
    pub queued: usize,
    /// Native worker slots, including obsolete and completed work.
    pub in_flight: usize,
    /// Keys not admitted in the last plan, counting distinct keys once.
    pub skipped: usize,
    /// Cumulative count of keys removed from the managed set.
    pub evicted: usize,
    pub cache: Stats,
}

#[cfg(not(target_arch = "wasm32"))]
type Worker<T, K> = crate::DecodeQueue<Resident<T>, (K, usize), (T, usize)>;

/// Reserve byte ceilings in priority order, retain unused assets in recency
/// order while they fit, and reject oversized replacements before publication.
/// Snapshot readers, decoder scratch space and GPU allocations are separate.
///
/// ```
/// use tide3d_assets::AssetStream;
/// let mut stream = AssetStream::new(12, Vec::<u8>::len);
/// stream.plan([("dock", 8), ("hill", 8), ("sky", 4)]).unwrap();
/// let first = stream.next_job().unwrap();
/// assert_eq!(first.key(), &"dock");
/// first.complete(Ok(vec![7; 6]));
/// assert_eq!(stream.stats().skipped, 1);
/// assert_eq!(stream.get(&"dock").unwrap().bytes(), 6);
/// ```
pub struct AssetStream<T, K = String> {
    cache: AssetCache<Resident<T>, K>,
    slots: HashMap<K, Slot<T>>,
    order: Vec<K>,
    pending: VecDeque<K>,
    budget: usize,
    measure: fn(&T) -> usize,
    live: Arc<AtomicUsize>,
    skipped: usize,
    evicted: usize,
    #[cfg(not(target_arch = "wasm32"))]
    worker: Option<Worker<T, K>>,
}

impl<T, K: Clone + Eq + Hash> AssetStream<T, K> {
    /// Measure a stable payload in bytes. A budget of zero admits no keys.
    pub fn new(budget: usize, measure: fn(&T) -> usize) -> Self {
        Self {
            cache: AssetCache::default(),
            slots: HashMap::new(),
            order: vec![],
            pending: VecDeque::new(),
            budget,
            measure,
            live: Arc::default(),
            skipped: 0,
            evicted: 0,
            #[cfg(not(target_arch = "wasm32"))]
            worker: None,
        }
    }

    /// Replan on a changed view. Costs are positive per-key upper bounds,
    /// stable while a key is retained. Repeated references share one slot.
    /// Invalid costs leave the previous plan intact. An item that cannot
    /// fit does not block smaller, lower priority items.
    pub fn plan(
        &mut self,
        demand: impl IntoIterator<Item = (K, usize)>,
    ) -> Result<(), &'static str> {
        let mut remaining = self.budget;
        let mut seen = HashMap::new();
        let mut order = Vec::new();
        for (key, bytes) in demand {
            if bytes == 0 || self.slots.get(&key).is_some_and(|s| s.limit != bytes) {
                return Err("expected a stable positive reservation per key");
            }
            if let Some(old) = seen.insert(key.clone(), bytes) {
                if old != bytes {
                    return Err("conflicting duplicate reservations");
                }
                continue;
            }
            if bytes <= remaining {
                remaining -= bytes;
                order.push(key);
            }
        }
        self.skipped = seen.len() - order.len();
        // A newly demanded key always outranks an old warm one. Keep only
        // completed values off screen. Dropped slots invalidate their tickets.
        for key in self.order.drain(..) {
            let slot = &self.slots[&key];
            if !seen.contains_key(&key)
                && slot.limit <= remaining
                && !slot.handle.loading()
                && slot.handle.version() != 0
            {
                remaining -= slot.limit;
                order.push(key);
            }
        }
        let mut slots = HashMap::with_capacity(order.len());
        for key in &order {
            let slot = self.slots.remove(key).unwrap_or_else(|| {
                let (handle, unsent) = self.cache.request(key.clone());
                Slot {
                    limit: seen[key],
                    handle,
                    unsent,
                }
            });
            slots.insert(key.clone(), slot);
        }
        self.evicted += self.slots.len();
        // Forget the weak cache keys explicitly. A racing worker checking
        // is_current() may temporarily keep a retiring entry alive.
        let entries = self.cache.entries.get_mut().unwrap();
        for key in self.slots.keys() {
            entries.remove(key);
        }
        self.slots = slots;
        self.order = order;
        self.rebuild_queue();
        Ok(())
    }

    fn rebuild_queue(&mut self) {
        self.pending.clear();
        self.pending.extend(
            self.order
                .iter()
                .filter(|k| self.slots[*k].unsent.is_some())
                .cloned(),
        );
    }

    /// Retry a failed key or invalidate an in-progress request. The old
    /// revision remains readable until a valid replacement is published.
    pub fn reload(&mut self, key: &K) -> bool {
        let Some(slot) = self.slots.get_mut(key) else {
            return false;
        };
        slot.unsent = Some(self.cache.reload(key.clone()).1);
        self.rebuild_queue();
        true
    }

    pub fn get(&self, key: &K) -> Option<Arc<Resident<T>>> {
        self.slots.get(key)?.handle.get()
    }

    pub fn error(&self, key: &K) -> Option<String> {
        self.slots.get(key)?.handle.error()
    }

    /// Take the highest-priority unsent job for a host-managed loader.
    pub fn next_job(&mut self) -> Option<StreamJob<T, K>> {
        let key = self.pending.pop_front()?;
        let slot = self.slots.get_mut(&key).unwrap();
        Some(StreamJob {
            key,
            limit: slot.limit,
            ticket: slot.unsent.take().unwrap(),
            measure: self.measure,
            live: self.live.clone(),
        })
    }

    /// Walk the managed set to sample usage. Concurrent manual completions
    /// can change counts while this diagnostic snapshot is being collected.
    pub fn stats(&self) -> StreamStats {
        let mut stats = StreamStats {
            queued: self.pending.len(),
            skipped: self.skipped,
            evicted: self.evicted,
            cache: self.cache.stats(),
            ..Default::default()
        };
        #[cfg(not(target_arch = "wasm32"))]
        if let Some(worker) = &self.worker {
            stats.in_flight = worker.in_flight();
        }
        for slot in self.slots.values() {
            stats.reserved_bytes += slot.limit;
            if let Some(asset) = slot.handle.get() {
                stats.resident_bytes += asset.bytes;
            }
        }
        stats.retired_bytes = self.live.load(Relaxed).saturating_sub(stats.resident_bytes);
        stats
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl<T: Send + Sync + 'static, K: Clone + Eq + Hash + Send + 'static> AssetStream<T, K> {
    /// Read and decode on one native worker. Capacity bounds queued, active
    /// and completed but unpublished jobs together, independently of bytes.
    pub fn background(
        budget: usize,
        measure: fn(&T) -> usize,
        capacity: usize,
        mut load: impl FnMut(K) -> Result<T, String> + Send + 'static,
    ) -> std::io::Result<Self> {
        let mut stream = Self::new(budget, measure);
        stream.worker = Some(crate::DecodeQueue::staged(
            capacity,
            move |(key, limit)| checked(load(key)?, limit, measure),
        )?);
        Ok(stream)
    }

    /// Retire up to max_results slots, then fill free worker slots from the
    /// current plan without blocking. Errors and stale work consume slots.
    /// Returns the number of successful publications.
    pub fn pump(&mut self, max_results: usize) -> Result<usize, &'static str> {
        let worker = self
            .worker
            .as_mut()
            .ok_or("create an AssetStream with background decoding")?;
        let published = worker.poll_with(max_results, |data| Resident::new(data, &self.live));
        while worker.in_flight() < worker.capacity() {
            let Some(key) = self.pending.pop_front() else {
                break;
            };
            let slot = self.slots.get_mut(&key).unwrap();
            let ticket = slot.unsent.take().unwrap();
            worker
                .submit(ticket, (key, slot.limit))
                .map_err(|_| "background decoder stopped")?;
        }
        Ok(published)
    }
}

#[cfg(test)]
mod tests;
