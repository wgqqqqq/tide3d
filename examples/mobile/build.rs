fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") && cfg!(feature = "js") {
        println!("cargo:rerun-if-changed=ios/panel.c");
        println!("cargo:rustc-link-lib=framework=CoreText");
        cc::Build::new().file("ios/panel.c").compile("tide_panel");
        println!("cargo:rerun-if-changed=ios/display.m");
        cc::Build::new()
            .file("ios/display.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("tide_display");
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios")
        && cfg!(any(feature = "compare", feature = "js"))
    {
        println!("cargo:rerun-if-changed=ios/telemetry.m");
        cc::Build::new()
            .file("ios/telemetry.m")
            .compile("telemetry");
    }
}
