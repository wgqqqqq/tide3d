use super::*;

#[test]
fn priority_admission_deduplicates_skips_large_items_and_preserves_failed_plans() {
    let mut stream = AssetStream::new(10, Vec::<u8>::len);
    stream
        .plan([("near", 7), ("near", 7), ("large", 5), ("small", 3)])
        .unwrap();
    let stats = stream.stats();
    assert_eq!(
        (stats.cache.loads, stats.skipped, stats.reserved_bytes),
        (2, 1, 10)
    );
    assert!(stream.plan([("far", 0)]).is_err());
    assert!(stream.plan([("near", 1)]).is_err());
    assert!(stream.plan([("a", 1), ("a", 2)]).is_err());
    assert_eq!(stream.stats().queued, 2);
    let first = stream.next_job().unwrap();
    assert_eq!(*first.key(), "near");
    assert!(first.complete(Ok(vec![1; 5])));
    let a = stream.get(&"near").unwrap();
    let b = stream.get(&"near").unwrap();
    assert!(Arc::ptr_eq(&a, &b));
    let second = stream.next_job().unwrap();
    assert_eq!(*second.key(), "small");
    assert!(second.complete(Ok(vec![2; 3])));
    assert_eq!(stream.stats().resident_bytes, 8);
    assert!(stream.next_job().is_none());
    let mut zero = AssetStream::new(0, Vec::<u8>::len);
    zero.plan([("empty", 1)]).unwrap();
    assert_eq!(zero.stats().skipped, 1);
    assert!(zero.next_job().is_none());
}

#[test]
fn turn_back_cannot_publish_old_work_or_retire_the_replacement() {
    let mut stream = AssetStream::new(2, Vec::<u8>::len);
    stream.plan([(0, 2)]).unwrap();
    let first = stream.next_job().unwrap();
    stream.plan([(1000, 2)]).unwrap();
    let jump = stream.next_job().unwrap();
    assert!(!first.is_current());
    stream.plan([(0, 2)]).unwrap();
    let current = stream.next_job().unwrap();
    assert!(!jump.complete(Ok(vec![1])));
    assert!(!first.complete(Ok(vec![2])));
    assert!(current.complete(Ok(vec![3])));
    assert_eq!(stream.get(&0).unwrap()[0], 3);
    assert_eq!(stream.stats().evicted, 2);
    assert_eq!(stream.stats().cache.stale, 2);
    assert_eq!(stream.stats().cache.published, 1);
}

#[test]
fn warm_lru_reuses_backtracking_assets_and_preserves_external_snapshots() {
    let mut stream = AssetStream::new(3, Vec::<u8>::len);
    for i in 0..3 {
        stream.plan([(i, 1)]).unwrap();
        let key = stream.next_job().unwrap();
        key.complete(Ok(vec![i]));
    }
    let old = stream.get(&1).unwrap();
    stream.plan([(0, 1)]).unwrap();
    assert!(stream.next_job().is_none());
    stream.plan([(3, 1)]).unwrap();
    assert!(stream.get(&1).is_none());
    assert!(stream.get(&0).is_some() && stream.get(&2).is_some());
    assert_eq!(stream.stats().retired_bytes, 1);
    assert_eq!(stream.stats().reserved_bytes, 3);
    assert_eq!(stream.stats().resident_bytes, 2);
    assert_eq!(old[0], 1);
    drop(old);
    assert_eq!(stream.stats().retired_bytes, 0);
}

#[test]
fn oversized_failed_and_cancelled_replacements_preserve_the_last_good_snapshot() {
    let mut stream = AssetStream::new(4, Vec::<u8>::len);
    stream.plan([(3, 4)]).unwrap();
    stream.next_job().unwrap().complete(Ok(vec![1; 3]));
    let previous = stream.get(&3).unwrap();
    let mut reload = || {
        assert!(stream.reload(&3));
        stream.next_job().unwrap()
    };
    let obsolete = reload();
    let latest = reload();
    assert!(!obsolete.complete(Ok(vec![2])));
    assert!(latest.complete(Ok(vec![3; 5])));
    assert!(stream.error(&3).unwrap().contains("exceeds reservation"));
    assert!(Arc::ptr_eq(&previous, &stream.get(&3).unwrap()));
    assert!(stream.reload(&3));
    stream.next_job().unwrap().complete(Err("invalid".into()));
    assert_eq!(stream.error(&3).as_deref(), Some("invalid"));
    assert!(stream.reload(&3));
    drop(stream.next_job());
    assert_eq!(stream.stats().cache.cancelled, 1);
    assert!(Arc::ptr_eq(&previous, &stream.get(&3).unwrap()));
    assert!(stream.reload(&3));
    stream.next_job().unwrap().complete(Ok(vec![9; 4]));
    assert!(stream.error(&3).is_none());
    assert_eq!(stream.stats().resident_bytes, 4);
    assert_eq!(stream.stats().retired_bytes, 3);
    drop(previous);
    assert_eq!(stream.stats().retired_bytes, 0);
}

#[test]
fn moving_priorities_reorder_unsent_jobs_without_reissuing_tickets() {
    let mut stream = AssetStream::new(3, Vec::<u8>::len);
    stream.plan([(0, 1), (1, 1), (2, 1)]).unwrap();
    let a = stream.next_job().unwrap();
    stream.plan([(2, 1), (1, 1), (0, 1)]).unwrap();
    let b = stream.next_job().unwrap();
    assert!(a.is_current());
    assert_eq!(*b.key(), 2);
    assert_eq!(stream.stats().cache.loads, 3);
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn limited_pumps_include_stale_work_and_rejections() {
    use std::{
        sync::mpsc,
        time::{Duration, Instant},
    };
    const TIMEOUT: Duration = Duration::from_secs(10);
    let (started, wait) = mpsc::channel();
    let (resume, blocked) = mpsc::channel();
    let mut stream = AssetStream::background(6, Vec::<u8>::len, 2, move |n| {
        if n == 0 {
            started.send(()).unwrap();
            blocked.recv_timeout(TIMEOUT).unwrap();
        }
        Ok(vec![1; n])
    })
    .unwrap();
    stream.plan([(0, 2), (1, 2)]).unwrap();
    assert_eq!(stream.pump(0).unwrap(), 0);
    wait.recv_timeout(TIMEOUT).unwrap();
    assert_eq!(stream.stats().in_flight, 2);
    stream.plan([(2, 2), (3, 2), (1, 2)]).unwrap();
    assert_eq!(stream.pump(0).unwrap(), 0);
    resume.send(()).unwrap();
    let start = Instant::now();
    let mut published = 0;
    while stream.stats().in_flight > 0 {
        let count = stream.pump(1).unwrap();
        assert!(count <= 1);
        published += count;
        assert!(stream.stats().reserved_bytes <= 6);
        assert!(start.elapsed() < TIMEOUT);
        std::thread::sleep(Duration::from_millis(1));
    }
    let stats = stream.stats();
    assert_eq!(
        (published, stats.cache.ready, stats.resident_bytes),
        (2, 2, 3)
    );
    assert_eq!((stats.cache.stale, stats.cache.failures), (1, 1));
    assert!(stream.get(&0).is_none() && stream.get(&3).is_none());
    assert!(stream.error(&3).unwrap().contains("exceeds reservation"));
}
