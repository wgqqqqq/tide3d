//! Bounded native CPU decoding. A host decides when decoded objects become live.
use crate::Request;
use std::{
    io,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender, TryRecvError, TrySendError},
    },
    thread,
};

type Job<T, U> = (Request<T>, U);
type Completed<T, D> = Option<(Request<T>, Result<D, String>)>;

/// Decode inputs of type `U` into assets of type `T` on a single worker.
/// The capacity includes waiting, running and completed but unpublished work.
/// Publication happens in [poll](Self::poll) or [poll_with](Self::poll_with).
/// For staged loads, `D` is the intermediate result passed to the host.
///
/// ```
/// # fn main() -> std::io::Result<()> {
/// use tide3d_assets::{AssetCache, DecodeQueue};
/// let cache = AssetCache::new();
/// let (handle, ticket) = cache.request("message");
/// let mut jobs = DecodeQueue::new(2, |bytes| {
///     String::from_utf8(bytes).map_err(|e| e.to_string())
/// })?;
/// jobs.submit(ticket.unwrap(), b"hello".to_vec()).unwrap();
/// // Poll on subsequent frames while keeping the handle alive.
/// jobs.poll(1);
/// if let Some(value) = handle.get() {
///     assert_eq!(*value, "hello");
/// }
/// # Ok(())
/// # }
/// ```
pub struct DecodeQueue<T, U, D = T> {
    jobs: SyncSender<Job<T, U>>,
    results: Receiver<Completed<T, D>>,
    capacity: usize,
    in_flight: usize,
    stopped: Arc<AtomicBool>,
}

impl<T, U, D> DecodeQueue<T, U, D> {
    /// Decode to an intermediate value for host preparation in [poll_with](Self::poll_with).
    pub fn staged(
        capacity: usize,
        mut decode: impl FnMut(U) -> Result<D, String> + Send + 'static,
    ) -> io::Result<Self>
    where
        T: Send + Sync + 'static,
        U: Send + 'static,
        D: Send + 'static,
    {
        if capacity == 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "expected a positive decode capacity",
            ));
        }
        let (jobs, pending) = mpsc::sync_channel::<Job<T, U>>(capacity);
        let (ready, results) = mpsc::sync_channel(capacity);
        let stopped = Arc::new(AtomicBool::new(false));
        let stop = stopped.clone();
        thread::Builder::new()
            .name("tide3d-decode".into())
            .spawn(move || {
                while let Ok((ticket, input)) = pending.recv() {
                    if stop.load(Ordering::Acquire) {
                        break;
                    }
                    let outcome = if ticket.is_current() {
                        Some((ticket, decode(input)))
                    } else {
                        // Retire one slot without spending time on an obsolete input.
                        drop(ticket);
                        None
                    };
                    if ready.send(outcome).is_err() {
                        break;
                    }
                }
            })?;
        Ok(Self {
            jobs,
            results,
            capacity,
            in_flight: 0,
            stopped,
        })
    }

    /// Attempt to enqueue immediately. Both [TrySendError] variants return
    /// the original ticket and input. Save a full-queue pair for a later frame.
    pub fn submit(
        &mut self,
        ticket: Request<T>,
        input: U,
    ) -> Result<(), TrySendError<(Request<T>, U)>> {
        if self.in_flight == self.capacity {
            return Err(TrySendError::Full((ticket, input)));
        }
        self.jobs.try_send((ticket, input))?;
        self.in_flight += 1;
        Ok(())
    }

    /// Maximum number of outstanding slots, including completed results.
    pub fn capacity(&self) -> usize {
        self.capacity
    }

    /// Number of slots occupied until the host drains the corresponding results.
    pub fn in_flight(&self) -> usize {
        self.in_flight
    }

    /// Process up to `max_count` completed slots without waiting for decoding.
    /// Errors and stale tickets consume budget. Return successful publications.
    /// The host prepares each current decoded value before publication.
    /// Returning an error keeps the last good cache entry. A concurrent reload
    /// during preparation still invalidates the ticket before publication.
    pub fn poll_with(
        &mut self,
        max_count: usize,
        mut prepare: impl FnMut(D) -> Result<T, String>,
    ) -> usize {
        let mut published = 0;
        for _ in 0..max_count.min(self.in_flight) {
            let outcome = match self.results.try_recv() {
                Ok(r) => r,
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    // A panicked worker drops any tickets still in its inbox.
                    self.in_flight = 0;
                    break;
                }
            };
            self.in_flight -= 1;
            if let Some((ticket, result)) = outcome
                && ticket.is_current()
            {
                let result = result.and_then(&mut prepare);
                let valid = result.is_ok();
                if ticket.complete(result) && valid {
                    published += 1;
                }
            }
        }
        published
    }
}

impl<T, U> DecodeQueue<T, U> {
    /// Capacity must be positive. A decoder may own reusable scratch storage.
    pub fn new(
        capacity: usize,
        decode: impl FnMut(U) -> Result<T, String> + Send + 'static,
    ) -> io::Result<Self>
    where
        T: Send + Sync + 'static,
        U: Send + 'static,
    {
        Self::staged(capacity, decode)
    }

    /// Process up to `max_count` finished slots, returning successful publications.
    pub fn poll(&mut self, max_count: usize) -> usize {
        self.poll_with(max_count, Ok)
    }
}

impl<T, U, D> Drop for DecodeQueue<T, U, D> {
    fn drop(&mut self) {
        // The host never joins a decoder in the middle of an expensive job.
        // Disconnecting both channels cancels unpublished tickets.
        self.stopped.store(true, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::AssetCache;
    use std::time::{Duration, Instant};

    const TIMEOUT: Duration = Duration::from_secs(10);

    fn poll_one<T, U>(jobs: &mut DecodeQueue<T, U>) -> usize {
        let queued = jobs.in_flight();
        assert!(queued > 0);
        let start = Instant::now();
        while start.elapsed() < TIMEOUT {
            let published = jobs.poll(1);
            if jobs.in_flight() < queued {
                assert_eq!(jobs.in_flight(), queued - 1);
                return published;
            }
            thread::sleep(Duration::from_millis(1));
        }
        panic!("timed out waiting for decoder");
    }

    #[test]
    fn capacity_includes_waiting_results_and_a_retry_keeps_its_ticket() {
        assert!(DecodeQueue::<u8, u8>::new(0, Ok).is_err());
        let cache = AssetCache::new();
        let (a, first) = cache.reload("a");
        let (b, second) = cache.reload("b");
        let (c, third) = cache.reload("c");
        let (signal, done) = mpsc::channel();
        let mut jobs = DecodeQueue::new(2, move |bytes: Vec<u8>| {
            signal.send(thread::current().id()).unwrap();
            Ok(bytes[0])
        })
        .unwrap();
        jobs.submit(first, vec![1]).unwrap();
        jobs.submit(second, vec![2]).unwrap();
        for _ in 0..2 {
            assert_ne!(done.recv_timeout(TIMEOUT).unwrap(), thread::current().id());
        }
        assert_eq!(jobs.poll(0), 0);
        assert!(a.loading() && b.loading());
        let bytes = vec![3];
        let ptr = bytes.as_ptr();
        let Err(TrySendError::Full((ticket, original))) = jobs.submit(third, bytes) else {
            panic!("queue should return the job");
        };
        assert_eq!(original.as_ptr(), ptr);
        assert!(ticket.is_current());
        assert_eq!(poll_one(&mut jobs), 1);
        assert!(b.loading());
        jobs.submit(ticket, original).unwrap();
        assert_eq!(poll_one(&mut jobs), 1);
        assert_eq!(poll_one(&mut jobs), 1);
        assert_eq!([a, b, c].map(|h| *h.get().unwrap()), [1, 2, 3]);
        assert_eq!(cache.stats().cancelled, 0);
    }

    #[test]
    fn released_or_superseded_requests_skip_decode_and_cannot_publish() {
        let cache = AssetCache::new();
        let (started, wait) = mpsc::channel();
        let (resume, blocked) = mpsc::channel();
        let mut jobs = DecodeQueue::new(4, move |n| {
            started.send(n).unwrap();
            if n == 1 {
                blocked.recv_timeout(TIMEOUT).unwrap();
            }
            Ok(n)
        })
        .unwrap();
        let (a, first) = cache.reload("a");
        jobs.submit(first, 1).unwrap();
        assert_eq!(wait.recv_timeout(TIMEOUT).unwrap(), 1);
        let (_, obsolete) = cache.reload("a");
        jobs.submit(obsolete, 2).unwrap();
        let (b, unused) = cache.reload("b");
        jobs.submit(unused, 3).unwrap();
        drop(b);
        let (_, latest) = cache.reload("a");
        jobs.submit(latest, 4).unwrap();
        assert_eq!(jobs.poll(1), 0);
        resume.send(()).unwrap();
        assert_eq!(wait.recv_timeout(TIMEOUT).unwrap(), 4);
        for _ in 0..3 {
            assert_eq!(poll_one(&mut jobs), 0);
            assert!(a.loading());
        }
        assert_eq!(poll_one(&mut jobs), 1);
        assert_eq!(a.version(), 1);
        assert_eq!(*a.get().unwrap(), 4);
        assert_eq!(cache.stats().stale, 3);
    }

    #[test]
    fn failed_decode_keeps_last_revision_and_releases_capacity() {
        let cache = AssetCache::new();
        let mut jobs = DecodeQueue::new(1, |r| r).unwrap();
        let (handle, first) = cache.reload("a");
        first.complete(Ok(7));
        let old = handle.get().unwrap();
        let (_, invalid) = cache.reload("a");
        jobs.submit(invalid, Err("bad input".into())).unwrap();
        assert_eq!(poll_one(&mut jobs), 0);
        assert_eq!(handle.error().as_deref(), Some("bad input"));
        assert!(Arc::ptr_eq(&old, &handle.get().unwrap()));
        let (_, valid) = cache.reload("a");
        jobs.submit(valid, Ok(8)).unwrap();
        assert_eq!(poll_one(&mut jobs), 1);
        assert_eq!(handle.version(), 2);
        assert_eq!(*handle.get().unwrap(), 8);
        assert!(handle.error().is_none());
    }

    #[test]
    fn new_file_contents_and_read_errors_invalidate_deferred_uploads() {
        use crate::FileLoader;
        use std::{fs, path::PathBuf};

        struct Scratch(PathBuf);
        impl Drop for Scratch {
            fn drop(&mut self) {
                let _ = fs::remove_file(&self.0);
            }
        }

        let path = std::env::temp_dir().join(format!("tide3d-decode-{}.tmp", std::process::id()));
        fs::File::create_new(&path).unwrap();
        let path = Scratch(path);
        fs::write(&path.0, b"first").unwrap();
        let mut files = FileLoader::<Vec<u8>>::with_interval(Duration::from_millis(2));
        let current = files.watch(&path.0);
        let next = |files: &mut FileLoader<Vec<u8>>| {
            let start = Instant::now();
            let mut pending = None;
            loop {
                files.poll_reads(|_, ticket, bytes| pending = Some((ticket, bytes)));
                if let Some(job) = pending {
                    return job;
                }
                assert!(start.elapsed() < TIMEOUT);
                thread::sleep(Duration::from_millis(1));
            }
        };
        let (old, bytes) = next(&mut files);
        assert_eq!(bytes, b"first");
        fs::write(&path.0, b"second").unwrap();
        let (latest, bytes) = next(&mut files);
        assert!(!old.complete(Ok(Vec::new())));
        assert!(latest.complete(Ok(bytes)));
        assert_eq!(current.version(), 1);

        fs::write(&path.0, b"third").unwrap();
        let (unreadable, bytes) = next(&mut files);
        fs::remove_file(&path.0).unwrap();
        let start = Instant::now();
        while current.error().is_none() {
            files.poll_reads(|_, _, _| panic!("deleted file cannot be submitted"));
            assert!(start.elapsed() < TIMEOUT);
            thread::sleep(Duration::from_millis(1));
        }
        assert!(!unreadable.complete(Ok(bytes)));
        assert_eq!(current.version(), 1);
        assert_eq!(current.get().unwrap().as_slice(), b"second");
    }

    #[test]
    fn host_preparation_is_budgeted_and_can_reject_an_upload() {
        let cache = AssetCache::new();
        let (model, first) = cache.reload("mesh");
        first.complete(Ok(7));
        let mut jobs = DecodeQueue::staged(3, |n: u32| Ok(n.to_string())).unwrap();
        let (_, invalid) = cache.reload("mesh");
        jobs.submit(invalid, 0).unwrap();
        let (other, valid) = cache.reload("other");
        jobs.submit(valid, 8).unwrap();
        let host = thread::current().id();
        let mut published = 0;
        let start = Instant::now();
        while jobs.in_flight() > 0 {
            assert!(start.elapsed() < TIMEOUT);
            published += jobs.poll_with(1, |decoded| {
                assert_eq!(thread::current().id(), host);
                if decoded == "0" {
                    Err("upload rejected".into())
                } else {
                    Ok(decoded.parse::<i32>().unwrap())
                }
            });
            thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(published, 1);
        assert_eq!(model.version(), 1);
        assert_eq!(*model.get().unwrap(), 7);
        assert_eq!(model.error().as_deref(), Some("upload rejected"));
        assert_eq!(*other.get().unwrap(), 8);
    }

    #[test]
    fn dropping_queue_cancels_unpublished_requests_without_joining_decoder() {
        let cache = AssetCache::new();
        let (a, first) = cache.reload("a");
        let (b, second) = cache.reload("b");
        let (started, wait) = mpsc::channel();
        let (resume, blocked) = mpsc::channel();
        let mut jobs = DecodeQueue::new(2, move |n| {
            started.send(n).unwrap();
            blocked.recv_timeout(TIMEOUT).unwrap();
            Ok(n)
        })
        .unwrap();
        jobs.submit(first, 1).unwrap();
        jobs.submit(second, 2).unwrap();
        assert_eq!(wait.recv_timeout(TIMEOUT).unwrap(), 1);
        drop(jobs);
        resume.send(()).unwrap();
        let start = Instant::now();
        while a.loading() || b.loading() {
            assert!(start.elapsed() < TIMEOUT);
            thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(cache.stats().cancelled, 2);
        assert_eq!(cache.stats().published, 0);
        assert!(wait.try_recv().is_err());
    }
}
