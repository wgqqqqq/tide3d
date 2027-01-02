//! Optional WARP pin for CI readback tests. Only the build environment can
//! select the verified package. Stock hardware builds have no loader path.
pub fn load() -> Result<Option<libloading::Library>, libloading::Error> {
    let Some(path) = option_env!("TIDE_CI_WARP_PATH") else {
        return Ok(None);
    };
    let file = std::path::Path::new(path);
    assert!(file.is_absolute() && file.ends_with("d3d10warp.dll"));
    // SAFETY: the trusted build pins the official package digest and machine
    // architecture. Callers keep the library loaded past device teardown.
    unsafe { libloading::Library::new(file).map(Some) }
}
