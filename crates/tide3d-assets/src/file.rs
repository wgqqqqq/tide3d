//! Native file reads are isolated on one worker. The host may decode on its
//! own thread or forward changed bytes and a cache ticket to a CPU worker.
use super::{AssetCache, Entry, Handle, Request, Stats};
use std::{
    collections::HashMap,
    fs::{File, Metadata},
    io::{self, Read},
    path::{Path, PathBuf},
    sync::{
        Arc, Weak,
        mpsc::{self, Receiver, Sender, TryRecvError},
    },
    thread,
    time::{Duration, Instant, SystemTime},
};

const MAX_BYTES: u64 = 128 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq)]
struct Stamp {
    len: u64,
    modified: SystemTime,
}

impl Stamp {
    fn of(meta: &Metadata) -> io::Result<Self> {
        if !meta.is_file() || meta.len() > MAX_BYTES {
            return Err(io::Error::other("expected a regular file up to 128 MiB"));
        }
        Ok(Self {
            len: meta.len(),
            modified: meta.modified()?,
        })
    }
}

struct Probe {
    path: PathBuf,
    stamp: Option<Stamp>,
    // Each explicit reload has a fresh identity, even for the same path.
    owner: Weak<()>,
}

struct Update {
    probe: Probe,
    data: io::Result<Option<(Stamp, Vec<u8>)>>,
}

fn read(probe: &Probe) -> io::Result<Option<(Stamp, Vec<u8>)>> {
    let stamp = Stamp::of(&probe.path.metadata()?)?;
    if probe.stamp == Some(stamp) {
        return Ok(None);
    }
    let mut file = File::open(&probe.path)?;
    let mut bytes = Vec::with_capacity(stamp.len as usize);
    (&mut file).take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != stamp.len || Stamp::of(&file.metadata()?)? != stamp {
        return Err(io::Error::other("file changed during read"));
    }
    Ok(Some((stamp, bytes)))
}

struct Worker {
    send: Sender<Probe>,
    receive: Receiver<Update>,
}

impl Worker {
    fn start() -> io::Result<Self> {
        let (send, jobs) = mpsc::channel::<Probe>();
        // Bound completed byte buffers when the render loop is suspended.
        let (results, receive) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("tide3d-asset-io".into())
            .spawn(move || {
                while let Ok(probe) = jobs.recv() {
                    if probe.owner.strong_count() == 0 {
                        continue;
                    }
                    let data = read(&probe);
                    if results.send(Update { probe, data }).is_err() {
                        break;
                    }
                }
            })?;
        Ok(Self { send, receive })
    }

    fn enqueue<T>(&self, path: &Path, watch: &Watch<T>) -> io::Result<()> {
        self.send
            .send(Probe {
                path: path.to_owned(),
                stamp: watch.stamp,
                owner: Arc::downgrade(&watch.owner),
            })
            .map_err(|_| io::Error::other("file worker disconnected"))
    }
}

struct Watch<T> {
    entry: Weak<Entry<T>>,
    owner: Arc<()>,
    ticket: Option<Request<T>>,
    stamp: Option<Stamp>,
    last_error: Option<String>,
    // None while the probe is in flight.
    checked: Option<Instant>,
}

/// Polls regular files on a single I/O worker. Paths are lexical cache keys.
/// Prefer absolute paths if the process can change its working directory.
pub struct FileLoader<T> {
    cache: AssetCache<T, PathBuf>,
    worker: io::Result<Worker>,
    watches: HashMap<PathBuf, Watch<T>>,
    interval: Duration,
}

impl<T> Default for FileLoader<T> {
    fn default() -> Self {
        Self::with_interval(Duration::from_millis(250))
    }
}

impl<T> FileLoader<T> {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_interval(interval: Duration) -> Self {
        Self {
            cache: AssetCache::default(),
            worker: Worker::start(),
            watches: HashMap::new(),
            interval,
        }
    }

    /// Start one background read for this path or join an existing watch.
    pub fn watch(&mut self, path: impl AsRef<Path>) -> Handle<T> {
        let path = path.as_ref().to_owned();
        let (handle, request) = self.cache.request(path.clone());
        if let Some(ticket) = request {
            self.track(path, &handle, ticket);
        }
        handle
    }

    /// Force a read, including after edits that preserve size and timestamp.
    pub fn reload(&mut self, path: impl AsRef<Path>) -> Handle<T> {
        let path = path.as_ref().to_owned();
        let (handle, ticket) = self.cache.reload(path.clone());
        self.track(path, &handle, ticket);
        handle
    }

    fn track(&mut self, path: PathBuf, handle: &Handle<T>, ticket: Request<T>) {
        let watch = Watch {
            entry: Arc::downgrade(&handle.0),
            owner: Arc::new(()),
            ticket: Some(ticket),
            stamp: None,
            last_error: None,
            checked: None,
        };
        if let Ok(worker) = &self.worker
            && let Err(error) = worker.enqueue(&path, &watch)
        {
            self.worker = Err(error);
        }
        self.watches.insert(path, watch);
    }

    fn schedule(&mut self) {
        let Ok(worker) = &self.worker else {
            return;
        };
        let now = Instant::now();
        for (path, watch) in &mut self.watches {
            if watch
                .checked
                .is_some_and(|at| now.duration_since(at) >= self.interval)
            {
                if let Err(error) = worker.enqueue(path, watch) {
                    self.worker = Err(error);
                    return;
                }
                watch.checked = None;
            }
        }
    }

    /// Process available completions, then schedule due checks. Returns the
    /// number of successful publications. No file operations run on this
    /// thread. The supplied decoder runs synchronously for changed files.
    pub fn poll(&mut self, mut decode: impl FnMut(&Path, Vec<u8>) -> Result<T, String>) -> usize {
        let mut published = 0;
        self.poll_reads(|path, request, bytes| {
            let result = decode(path, bytes);
            let success = result.is_ok();
            if request.complete(result) && success {
                published += 1;
            }
        });
        published
    }

    /// Hand changed bytes and their publication ticket to an asynchronous
    /// decoder. A subsequent edit or I/O failure invalidates earlier tickets.
    /// Complete each request once, or drop it to cancel the load.
    pub fn poll_reads(&mut self, mut submit: impl FnMut(&Path, Request<T>, Vec<u8>)) {
        self.collect();
        if let Ok(worker) = &self.worker {
            loop {
                let Update { probe, data } = match worker.receive.try_recv() {
                    Ok(update) => update,
                    Err(TryRecvError::Empty) => break,
                    Err(TryRecvError::Disconnected) => {
                        self.worker = Err(io::Error::other("file worker disconnected"));
                        break;
                    }
                };
                let path = probe.path;
                let Some(watch) = self.watches.get_mut(&path) else {
                    continue;
                };
                if !Weak::ptr_eq(&probe.owner, &Arc::downgrade(&watch.owner)) {
                    continue;
                }
                watch.checked = Some(Instant::now());
                let Some(_lease) = watch.entry.upgrade() else {
                    continue;
                };
                let bytes = match data {
                    Ok(None) => continue,
                    Ok(Some((stamp, bytes))) => {
                        watch.stamp = Some(stamp);
                        watch.last_error = None;
                        Ok(bytes)
                    }
                    Err(error) => {
                        watch.stamp = None;
                        let message = error.to_string();
                        if watch.last_error.as_ref() == Some(&message) {
                            continue;
                        }
                        watch.last_error = Some(message.clone());
                        Err(message)
                    }
                };
                let request = watch
                    .ticket
                    .take()
                    .unwrap_or_else(|| self.cache.reload(path.clone()).1);
                match bytes {
                    Ok(bytes) => submit(&path, request, bytes),
                    Err(error) => {
                        request.complete(Err(error));
                    }
                }
                watch.checked = Some(Instant::now());
            }
        }
        self.schedule();
        if let Err(error) = &self.worker {
            for (path, watch) in self.watches.drain() {
                if let Some(_lease) = watch.entry.upgrade() {
                    let ticket = watch.ticket.unwrap_or_else(|| self.cache.reload(path).1);
                    ticket.complete(Err(error.to_string()));
                }
            }
        }
    }

    /// Stop watching paths with no live handles. Polling calls this too.
    pub fn collect(&mut self) -> usize {
        self.watches
            .retain(|_, watch| watch.entry.strong_count() != 0);
        self.cache.collect()
    }

    pub fn stats(&self) -> Stats {
        self.cache.stats()
    }
}
