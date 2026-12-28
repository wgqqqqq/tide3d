fn main() {
    let os = std::env::var("CARGO_CFG_TARGET_OS").unwrap();
    let lib = match os.as_str() {
        "android" => "aaudio",
        "ios" | "macos" => "framework=AudioToolbox",
        _ => return,
    };
    println!("cargo:rerun-if-changed=src/output.c");
    cc::Build::new()
        .file("src/output.c")
        .std("c11")
        .compile("tide_audio");
    println!("cargo:rustc-link-lib={lib}");
}
