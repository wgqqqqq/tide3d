fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        println!("cargo:rerun-if-changed=../mobile/ios/telemetry.m");
        cc::Build::new()
            .file("../mobile/ios/telemetry.m")
            .compile("tide_city_telemetry");
        println!("cargo:rustc-link-lib=framework=Foundation");
    }
}
