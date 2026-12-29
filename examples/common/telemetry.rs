//! One process sample per completed pass, outside all frame timings.

#[cfg(target_os = "android")]
pub fn sample() -> serde_json::Value {
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let kib = |key: &str| {
        status.lines().find_map(|line| {
            line.strip_prefix(key)?
                .split_whitespace()
                .next()?
                .parse::<u64>()
                .ok()
        })
    };
    serde_json::json!({
        "pid": std::process::id(),
        "rssKiB": kib("VmRSS:"),
        "peakRssKiB": kib("VmHWM:"),
    })
}

#[cfg(target_os = "ios")]
pub fn sample() -> serde_json::Value {
    unsafe extern "C" {
        fn tide3d_ios_power(cpu_us: *mut u64) -> i32;
        fn tide3d_ios_sample(rss: *mut u64, peak: *mut u64, footprint: *mut u64) -> i32;
    }
    let (mut rss, mut peak, mut footprint) = (0, 0, 0);
    // SAFETY: ios/telemetry.m writes up to three u64 values and retains no pointers.
    let state = unsafe { tide3d_ios_sample(&mut rss, &mut peak, &mut footprint) };
    let mut cpu_us = 0;
    // SAFETY: the helper writes one u64 synchronously and keeps no pointer.
    let low_power = unsafe { tide3d_ios_power(&mut cpu_us) } != 0;
    let thermal = match state {
        0 => Some("nominal"),
        1 => Some("fair"),
        2 => Some("serious"),
        3 => Some("critical"),
        _ => None,
    };
    serde_json::json!({
        "pid": std::process::id(),
        "rssKiB": (rss != 0).then_some(rss),
        "peakRssKiB": (peak != 0).then_some(peak),
        "footprintKiB": (footprint != 0).then_some(footprint),
        "thermalState": thermal,
        "cpuUs": (cpu_us != 0).then_some(cpu_us),
        "lowPowerMode": low_power,
        "simulator": cfg!(target_abi = "sim"),
    })
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
pub fn sample() -> serde_json::Value {
    serde_json::Value::Null
}
