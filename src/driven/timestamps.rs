//! Optional diagnostics for adapters that sample only at pass boundaries.
//! Scope to a single synchronous draw and view. Other passes on the owner
//! thread (including JS offscreen renderers) must not consume these indices.
use std::cell::RefCell;
use wgpu as gpu;

struct Sample {
    target: gpu::TextureView,
    queries: gpu::QuerySet,
    first: u32,
    passes: u32,
}

thread_local! {
    static ACTIVE: RefCell<Option<Sample>> = const { RefCell::new(None) };
}

/// Write a timestamp pair to `first..first+2` on the indexed color pass
/// targeting this exact view. The host supplies a timestamp query set on
/// the same device. Use the result only if exactly one matching pass ran.
/// Excludes visibility, shadow, refraction capture and post-processing.
pub fn with_color_timestamps<T>(
    target: &gpu::TextureView,
    queries: &gpu::QuerySet,
    first: u32,
    draw: impl FnOnce() -> T,
) -> (T, bool) {
    struct Scope(Option<Sample>);
    impl Drop for Scope {
        fn drop(&mut self) {
            ACTIVE.set(self.0.take());
        }
    }
    let _scope = Scope(ACTIVE.replace(Some(Sample {
        target: target.clone(),
        queries: queries.clone(),
        first,
        passes: 0,
    })));
    let result = draw();
    let valid = ACTIVE.with_borrow(|s| s.as_ref().is_some_and(|s| s.passes == 1));
    (result, valid)
}

pub(super) fn color_pass(target: &gpu::TextureView) -> Option<(gpu::QuerySet, u32)> {
    ACTIVE.with_borrow_mut(|sample| {
        let s = sample.as_mut().filter(|s| s.target == *target)?;
        s.passes += 1;
        (s.passes == 1).then(|| (s.queries.clone(), s.first))
    })
}
