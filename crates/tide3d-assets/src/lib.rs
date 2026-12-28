//! Weakly cached assets. A host owns the I/O and decoding policy, including
//! browser fetches. Only the latest request may publish a replacement.
//!
//! ```
//! use tide3d_assets::AssetCache;
//! let cache = AssetCache::new();
//! let (handle, ticket) = cache.request("models/reef.glb");
//! let (other, duplicate) = cache.request("models/reef.glb");
//! assert!(duplicate.is_none());
//! assert!(ticket.unwrap().complete(Ok(vec![1, 2, 3])));
//! assert_eq!(other.get().unwrap().as_slice(), &[1, 2, 3]);
//! drop((handle, other));
//! assert_eq!(cache.collect(), 1);
//! ```
#![forbid(unsafe_code)]

#[cfg(not(target_arch = "wasm32"))]
mod decode;
#[cfg(not(target_arch = "wasm32"))]
pub use decode::DecodeQueue;
#[cfg(not(target_arch = "wasm32"))]
mod file;
#[cfg(not(target_arch = "wasm32"))]
pub use file::FileLoader;
mod stream;
pub use stream::{AssetStream, Resident, StreamJob, StreamStats};

use std::{
    collections::HashMap,
    hash::Hash,
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicUsize, Ordering::Relaxed},
    },
};

/// Current entry counts and lifetime counters. Concurrent requests can change
/// the counters while a snapshot is being collected.
#[derive(Debug, Default, Copy, Clone, PartialEq, Eq)]
pub struct Stats {
    pub entries: usize,
    pub ready: usize,
    pub pending: usize,
    /// Requests satisfied by an existing value or in-progress load.
    pub hits: usize,
    /// Issued tickets, including explicit reloads.
    pub loads: usize,
    pub published: usize,
    pub failures: usize,
    pub stale: usize,
    pub cancelled: usize,
}

#[derive(Default)]
struct Counts {
    hits: AtomicUsize,
    loads: AtomicUsize,
    published: AtomicUsize,
    failures: AtomicUsize,
    stale: AtomicUsize,
    cancelled: AtomicUsize,
}

struct State<T> {
    data: Option<Arc<T>>,
    version: u64,
    generation: u64,
    loading: bool,
    error: Option<String>,
}

impl<T> State<T> {
    fn empty() -> Self {
        Self {
            data: None,
            version: 0,
            generation: 0,
            loading: false,
            error: None,
        }
    }
}

type Entry<T> = Mutex<State<T>>;

/// Clone a handle to follow replacements. Dropping the last handle releases
/// the cache's value. Snapshots borrowed via `get` remain valid on their own.
pub struct Handle<T>(Arc<Entry<T>>);

impl<T> Clone for Handle<T> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

impl<T> Handle<T> {
    /// The last successfully published value, including during a reload.
    pub fn get(&self) -> Option<Arc<T>> {
        self.0.lock().unwrap().data.clone()
    }

    /// Read version and value in one critical section.
    pub fn snapshot(&self) -> Option<(u64, Arc<T>)> {
        let state = self.0.lock().unwrap();
        Some((state.version, state.data.clone()?))
    }

    /// Starts at zero and increases only on successful publication.
    pub fn version(&self) -> u64 {
        self.0.lock().unwrap().version
    }

    pub fn loading(&self) -> bool {
        self.0.lock().unwrap().loading
    }

    pub fn error(&self) -> Option<String> {
        self.0.lock().unwrap().error.clone()
    }
}

/// A single-use completion right. It never keeps unused assets alive.
#[must_use = "dropping an unfinished request cancels it"]
pub struct Request<T> {
    entry: Weak<Entry<T>>,
    generation: u64,
    counts: Arc<Counts>,
    done: bool,
}

impl<T> Request<T> {
    /// Skip expensive work if the handle disappeared or a reload superseded us.
    /// The publication check in `complete` also covers races after this call.
    pub fn is_current(&self) -> bool {
        self.entry.upgrade().is_some_and(|entry| {
            let state = entry.lock().unwrap();
            state.loading && state.generation == self.generation
        })
    }

    /// Return true when this result was current. An accepted error records a
    /// diagnostic while keeping the previous good value and version intact.
    pub fn complete(mut self, result: Result<T, String>) -> bool {
        self.done = true;
        self.finish(Some(result))
    }

    fn finish(&self, result: Option<Result<T, String>>) -> bool {
        let Some(entry) = self.entry.upgrade() else {
            self.counts.stale.fetch_add(1, Relaxed);
            return false;
        };
        let mut state = entry.lock().unwrap();
        if state.generation != self.generation || !state.loading {
            self.counts.stale.fetch_add(1, Relaxed);
            return false;
        }
        state.loading = false;
        match result {
            Some(Ok(value)) => {
                state.version += 1;
                state.error = None;
                let previous = state.data.replace(Arc::new(value));
                self.counts.published.fetch_add(1, Relaxed);
                // A user type's destructor may itself access this cache.
                drop(state);
                drop(previous);
            }
            Some(Err(error)) => {
                state.error = Some(error);
                self.counts.failures.fetch_add(1, Relaxed);
            }
            None => {
                state.error = Some("asset request cancelled".into());
                self.counts.cancelled.fetch_add(1, Relaxed);
            }
        }
        true
    }
}

impl<T> Drop for Request<T> {
    fn drop(&mut self) {
        if !self.done {
            self.finish(None);
        }
    }
}

/// A string-keyed cache by default. Share it across native threads with Arc.
/// The cache owns only weak references. Use `collect` to remove unused keys.
pub struct AssetCache<T, K = String> {
    entries: Mutex<HashMap<K, Weak<Entry<T>>>>,
    counts: Arc<Counts>,
}

impl<T, K> Default for AssetCache<T, K> {
    fn default() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            counts: Arc::default(),
        }
    }
}

impl<T> AssetCache<T> {
    pub fn new() -> Self {
        Self::default()
    }
}

impl<T, K: Eq + Hash> AssetCache<T, K> {
    /// The first request starts a load. Pending and ready entries share one
    /// handle. A failed initial load can be retried with a fresh request.
    pub fn request(&self, key: impl Into<K>) -> (Handle<T>, Option<Request<T>>) {
        self.acquire(key.into(), false)
    }

    /// Supersede an older load even if it has not finished yet.
    pub fn reload(&self, key: impl Into<K>) -> (Handle<T>, Request<T>) {
        let (handle, request) = self.acquire(key.into(), true);
        (
            handle,
            request.expect("forced reload always issues a ticket"),
        )
    }

    fn acquire(&self, key: K, force: bool) -> (Handle<T>, Option<Request<T>>) {
        let entry = {
            let mut entries = self.entries.lock().unwrap();
            let slot = entries.entry(key).or_default();
            slot.upgrade().unwrap_or_else(|| {
                let entry = Arc::new(Mutex::new(State::empty()));
                *slot = Arc::downgrade(&entry);
                entry
            })
        };
        let mut state = entry.lock().unwrap();
        let request = if !force && (state.loading || state.data.is_some()) {
            self.counts.hits.fetch_add(1, Relaxed);
            None
        } else {
            state.generation += 1;
            state.loading = true;
            state.error = None;
            self.counts.loads.fetch_add(1, Relaxed);
            Some(Request {
                generation: state.generation,
                counts: self.counts.clone(),
                entry: Arc::downgrade(&entry),
                done: false,
            })
        };
        drop(state);
        (Handle(entry), request)
    }

    /// Remove metadata for unused keys, returning the number removed.
    pub fn collect(&self) -> usize {
        let mut entries = self.entries.lock().unwrap();
        let before = entries.len();
        entries.retain(|_, entry| entry.strong_count() != 0);
        before - entries.len()
    }

    pub fn stats(&self) -> Stats {
        let entries: Vec<_> = self
            .entries
            .lock()
            .unwrap()
            .values()
            .filter_map(Weak::upgrade)
            .collect();
        let mut stats = Stats {
            entries: entries.len(),
            hits: self.counts.hits.load(Relaxed),
            loads: self.counts.loads.load(Relaxed),
            published: self.counts.published.load(Relaxed),
            failures: self.counts.failures.load(Relaxed),
            stale: self.counts.stale.load(Relaxed),
            cancelled: self.counts.cancelled.load(Relaxed),
            ..Stats::default()
        };
        for entry in entries {
            let state = entry.lock().unwrap();
            stats.ready += usize::from(state.data.is_some());
            stats.pending += usize::from(state.loading);
        }
        stats
    }
}

#[cfg(test)]
mod tests;
