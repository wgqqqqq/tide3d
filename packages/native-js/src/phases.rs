//! Record the Rust simulation portion of a synchronous JS turn. The NSH
//! session opens a scope on the QuickJS owner thread. No per-entity probes.
use std::{cell::Cell, time::Instant};

thread_local! {
    static ACTIVE: Cell<Option<f64>> = const { Cell::new(None) };
}

pub(super) fn simulation<T>(op: impl FnOnce() -> T) -> T {
    let Some(elapsed) = ACTIVE.get() else {
        return op();
    };
    let start = Instant::now();
    let value = op();
    ACTIVE.set(Some(elapsed + start.elapsed().as_secs_f64() * 1000.));
    value
}

#[cfg(feature = "nsh")]
pub(super) fn sample<T>(op: impl FnOnce() -> T) -> (T, f64) {
    struct Scope(Option<f64>);
    impl Drop for Scope {
        fn drop(&mut self) {
            ACTIVE.set(self.0);
        }
    }
    let _guard = Scope(ACTIVE.replace(Some(0.)));
    let result = op();
    (result, ACTIVE.get().unwrap_or_default())
}

#[cfg(all(test, feature = "nsh"))]
#[test]
fn simulation_samples_do_not_leak_across_frames() {
    assert_eq!(simulation(|| 42), 42);
    let (result, ms) = sample(|| {
        simulation(|| std::thread::sleep(std::time::Duration::from_millis(1)));
        47
    });
    assert!(ms > 0.);
    assert_eq!(result, 47);
    assert_eq!(sample(|| ()).1, 0.);
    assert_eq!(ACTIVE.get(), None);
}
