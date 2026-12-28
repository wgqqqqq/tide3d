//! Tiny standalone Cargo package. The starter source doubles as a CI example.
use super::{Result, cargo_path, output, run, tool, web};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};
const MAIN: &str = include_str!("../../../examples/hello.rs");
const HTML: &str = include_str!("starter.html");
const README: &str = r#"# My Tide3D scene

Edit src/main.rs and run cargo run --release in this directory.
The geometry, animation callback and camera are shared with WebGPU.

To preview the same project on the web, run cargo tide web PATH from
the Tide3D repository, passing this directory as PATH. Install the Wasm
target and matching wasm-bindgen CLI listed by cargo tide doctor first.
Edit index.html to customize the page. Generated files go to target/web.

The tide3d dependency points at your local checkout. Update the path in
Cargo.toml if you move the engine. This starter is an independent workspace.
"#;

pub fn new(path: &Path) -> Result<()> {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("Expected a project directory")?;
    if !name.starts_with(|ch: char| ch.is_ascii_alphabetic())
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    {
        return Err(
            "Use a project name starting with a letter, followed by letters, digits, - or _".into(),
        );
    }
    let root = env::current_dir().map_err(|e| e.to_string())?;
    let engine = root.to_str().ok_or("Expected a Unicode engine path")?;
    let manifest = format!(
        r#"[package]
name = "{name}"
version = "0.1.0"
edition = "2024"
publish = false

[dependencies]
tide3d = {{ path = {engine:?}, features = ["app"] }}

[[bin]]
name = "tide_app"
path = "src/main.rs"

[workspace]
"#
    );
    // Always claim a new directory before creating any files.
    fs::create_dir(path).map_err(|e| format!("Cannot create {} ({e})", path.display()))?;
    fs::create_dir(path.join("src")).map_err(|e| e.to_string())?;
    for (file, content) in [
        ("Cargo.toml", manifest.as_str()),
        ("src/main.rs", MAIN),
        ("index.html", HTML),
        ("README.md", README),
        (".gitignore", "/target/\n"),
    ] {
        fs::write(path.join(file), content).map_err(|e| format!("{file} ({e})"))?;
    }
    println!(
        "Created {}\n  cd {:?}\n  cargo run --release\n\nWeb preview from the Tide3D repository\n  cargo tide web {:?}",
        path.display(),
        path,
        path
    );
    Ok(())
}

pub fn serve(path: &Path, port: u16) -> Result<()> {
    let dir = path.canonicalize().map_err(|e| e.to_string())?;
    if !["index.html", "Cargo.toml", "src/main.rs"]
        .iter()
        .all(|f| dir.join(f).is_file())
    {
        return Err("Expected a project created by cargo tide new".into());
    }
    let cli = web::bindgen();
    if output(tool(&cli, &["--version"])).as_deref() != Some(web::EXPECTED) {
        return Err(web::INSTALL.into());
    }
    let target = env::var_os("CARGO_TARGET_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| dir.join("target"));
    run(Command::new(cargo_path())
        .args([
            "build",
            "--release",
            "--target",
            "wasm32-unknown-unknown",
            "--bin",
            "tide_app",
            "--manifest-path",
        ])
        .arg(dir.join("Cargo.toml"))
        .arg("--target-dir")
        .arg(&target))?;
    let out = dir.join("target/web");
    fs::create_dir_all(&out).map_err(|e| e.to_string())?;
    run(Command::new(cli)
        .args([
            "--target",
            "web",
            "--no-typescript",
            "--out-name",
            "tide3d",
            "--out-dir",
        ])
        .arg(&out)
        .arg(target.join("wasm32-unknown-unknown/release/tide_app.wasm")))?;
    fs::copy(dir.join("index.html"), out.join("index.html")).map_err(|e| e.to_string())?;
    web::listen(port, "/", Some(&out))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuses_existing_directories_and_invalid_names() {
        assert!(new(Path::new("src")).is_err());
        assert!(new(Path::new("invalid!")).is_err());
        assert!(new(Path::new("99")).is_err());
        assert!(MAIN.contains("app.run"));
    }
}
