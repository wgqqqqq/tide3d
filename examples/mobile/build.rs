fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") && cfg!(feature = "compare") {
        println!("cargo:rerun-if-changed=ios/telemetry.m");
        cc::Build::new()
            .file("ios/telemetry.m")
            .compile("telemetry");
    }
}
