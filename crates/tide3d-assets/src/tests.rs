use super::*;

#[test]
fn pending_and_ready_requests_share_one_value() {
    struct Item(u32);
    let cache = AssetCache::new();
    let (one, request) = cache.request("reef");
    let (two, duplicate) = cache.request("reef");
    assert!(one.loading());
    assert!(duplicate.is_none());
    assert!(request.unwrap().complete(Ok(Item(15))));
    let (three, hit) = cache.request("reef");
    assert!(hit.is_none());
    let a = one.get().unwrap();
    let (version, b) = two.snapshot().unwrap();
    assert_eq!((version, b.0), (1, 15));
    assert!(Arc::ptr_eq(&a, &b) && Arc::ptr_eq(&a, &three.get().unwrap()));
    assert_eq!(
        cache.stats(),
        Stats {
            entries: 1,
            ready: 1,
            loads: 1,
            hits: 2,
            published: 1,
            ..Stats::default()
        }
    );
}

#[test]
fn late_response_and_failure_cannot_roll_back_good_data() {
    let cache = AssetCache::new();
    let (handle, request) = cache.request("a");
    let obsolete = request.unwrap();
    let (_, fresh) = cache.reload("a");
    assert!(!obsolete.is_current());
    assert!(fresh.complete(Ok(3)));
    assert!(!obsolete.complete(Ok(2)));
    let (_, attempt) = cache.reload("a");
    assert!(handle.loading());
    let old = handle.get().unwrap();
    assert!(attempt.complete(Err("bad model".to_string())));
    assert_eq!(handle.error().as_deref(), Some("bad model"));
    assert_eq!(handle.version(), 1);
    assert!(Arc::ptr_eq(&old, &handle.get().unwrap()));
    let (_, replacement) = cache.reload("a");
    assert!(replacement.complete(Ok(4)));
    assert_eq!(handle.version(), 2);
    assert_eq!(handle.error(), None);
    assert_eq!((*old, *handle.get().unwrap()), (3, 4));
    assert_eq!(cache.stats().stale, 1);
    assert_eq!(cache.stats().failures, 1);
}

#[test]
fn cancelled_or_failed_first_load_can_retry() {
    let cache = AssetCache::new();
    let (handle, request) = cache.request("reef");
    drop(request);
    assert!(!handle.loading());
    assert_eq!(cache.stats().cancelled, 1);
    assert!(
        cache
            .request("reef")
            .1
            .unwrap()
            .complete(Err("retry".into()))
    );
    assert_eq!(handle.error().as_deref(), Some("retry"));
    assert!(cache.request("reef").1.unwrap().complete(Ok(8)));
    assert_eq!(handle.version(), 1);
    assert_eq!(*handle.get().unwrap(), 8);
    assert_eq!(cache.stats().loads, 3);
}

#[test]
fn reused_key_rejects_late_completion_and_snapshot_owns_its_lifetime() {
    let cache = AssetCache::new();
    let (old, ticket) = cache.request("same");
    drop(old);
    let (handle, new) = cache.request("same");
    assert!(!ticket.unwrap().complete(Ok(23)));
    assert!(new.unwrap().complete(Ok(24)));
    let snapshot = handle.get().unwrap();
    let weak = Arc::downgrade(&snapshot);
    drop(handle);
    assert_eq!(cache.stats().entries, 0);
    assert_eq!(cache.collect(), 1);
    assert_eq!(*snapshot, 24);
    drop(snapshot);
    assert!(weak.upgrade().is_none());
}

#[test]
fn dropping_old_request_does_not_cancel_a_new_one() {
    let cache = AssetCache::<()>::new();
    let (handle, first) = cache.request("same");
    let (_, last) = cache.reload("same");
    drop(first);
    assert!(handle.loading());
    assert_eq!(handle.error(), None);
    assert!(last.complete(Ok(())));
    assert_eq!(cache.stats().stale, 1);
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn simultaneous_requests_issue_one_ticket() {
    let cache = AssetCache::new();
    let barrier = std::sync::Barrier::new(4);
    let leases = std::thread::scope(|scope| {
        let workers: Vec<_> = (0..4)
            .map(|_| {
                scope.spawn(|| {
                    let (handle, ticket) = cache.request("shared");
                    barrier.wait();
                    if let Some(request) = ticket {
                        assert!(request.complete(Ok(21)));
                    }
                    handle
                })
            })
            .collect();
        workers
            .into_iter()
            .map(|w| w.join().unwrap())
            .collect::<Vec<_>>()
    });
    assert!(
        leases
            .iter()
            .all(|h| h.version() == 1 && *h.get().unwrap() == 21)
    );
    assert_eq!(cache.stats().hits, 3);
    assert_eq!(cache.stats().loads, 1);
    drop(leases);
    assert_eq!(cache.collect(), 1);
}

#[cfg(not(target_arch = "wasm32"))]
mod native {
    use super::*;
    use std::{
        fs,
        path::PathBuf,
        time::{Duration, Instant},
    };

    struct Scratch(PathBuf);
    impl Scratch {
        fn new() -> Self {
            static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
            let path = loop {
                let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let candidate =
                    std::env::temp_dir().join(format!("tide3d-assets-{}-{id}", std::process::id()));
                match fs::create_dir(&candidate) {
                    Ok(()) => break candidate,
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(e) => panic!("cannot create temporary directory ({e})"),
                }
            };
            Self(path.join("data"))
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
            let _ = fs::remove_dir(self.0.parent().unwrap());
        }
    }

    fn until(loader: &mut FileLoader<Vec<u8>>, expected: impl Fn() -> bool) {
        let start = Instant::now();
        while !expected() {
            loader.poll(|_, bytes| {
                if bytes.is_empty() {
                    Err("empty".to_owned())
                } else {
                    Ok(bytes)
                }
            });
            assert!(
                start.elapsed() < Duration::from_secs(10),
                "file event timeout"
            );
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    #[test]
    fn missing_file_recovery_invalid_update_and_release() {
        let path = Scratch::new();
        let mut files = FileLoader::with_interval(Duration::from_millis(5));
        let first = files.watch(&path.0);
        let follower = files.watch(&path.0);
        assert_eq!(files.stats().loads, 1);
        until(&mut files, || first.error().is_some());
        fs::write(&path.0, b"one").unwrap();
        until(&mut files, || first.version() == 1);
        let loaded = follower.get().unwrap();
        fs::write(&path.0, b"").unwrap();
        until(&mut files, || first.error().as_deref() == Some("empty"));
        assert_eq!(first.version(), 1);
        assert!(Arc::ptr_eq(&loaded, &first.get().unwrap()));
        fs::write(&path.0, b"second").unwrap();
        until(&mut files, || first.version() == 2);
        assert_eq!(follower.get().unwrap().as_slice(), b"second");
        assert_eq!(loaded.as_slice(), b"one");
        let weak = Arc::downgrade(&first.get().unwrap());
        drop(first);
        assert_eq!(files.collect(), 0);
        drop(follower);
        assert_eq!(files.collect(), 1);
        assert!(weak.upgrade().is_none());
    }

    #[test]
    fn collecting_pending_read_then_reusing_path_decodes_only_live_entry() {
        let path = Scratch::new();
        fs::write(&path.0, b"discard").unwrap();
        let mut files = FileLoader::with_interval(Duration::from_secs(3600));
        drop(files.watch(&path.0));
        assert_eq!(files.collect(), 1);
        fs::write(&path.0, b"current").unwrap();
        let active = files.watch(&path.0);
        until(&mut files, || !active.loading());
        assert_eq!(active.get().unwrap().as_slice(), b"current");
        assert_eq!(files.stats().published, 1);
        assert_eq!(files.stats().stale, 1);
    }

    #[test]
    fn a_directory_is_rejected_without_blocking_another_file() {
        let path = Scratch::new();
        fs::write(&path.0, b"valid").unwrap();
        let mut files = FileLoader::with_interval(Duration::from_secs(3600));
        let invalid = files.watch(path.0.parent().unwrap());
        let valid = files.watch(&path.0);
        until(&mut files, || !invalid.loading() && !valid.loading());
        assert!(invalid.error().unwrap().contains("regular file"));
        assert!(invalid.get().is_none());
        assert_eq!(valid.get().unwrap().as_slice(), b"valid");
        assert_eq!(files.stats().failures, 1);
        assert_eq!(files.stats().published, 1);
    }

    #[test]
    fn manual_reload_beats_pending_read_and_preserves_existing_handle() {
        let path = Scratch::new();
        fs::write(&path.0, b"data").unwrap();
        let mut files = FileLoader::with_interval(Duration::from_secs(3600));
        let handle = files.watch(&path.0);
        let current = files.reload(&path.0);
        until(&mut files, || handle.version() == 1);
        assert_eq!(files.stats().published, 1);
        assert_eq!(files.stats().stale, 1);
        assert!(Arc::ptr_eq(&handle.get().unwrap(), &current.get().unwrap()));
        let _again = files.reload(&path.0);
        until(&mut files, || current.version() == 2);
        assert_eq!(handle.version(), 2);
        assert_eq!(files.stats().published, 2);
    }
}
