//! Tiny standalone Cargo package. The starter source doubles as a CI example.
use super::{Result, cargo_path, output, run, tool, web};
use std::{
    env, fs,
    io::{ErrorKind, Write},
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

#[derive(Clone, Copy)]
pub enum Template {
    Hello,
    Game,
    Fish,
}

pub fn new(path: &Path, template: Template) -> Result<()> {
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
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .map_err(|e| e.to_string())?;
    // Read the example at generation time so edits to the checked-out
    // example do not require rebuilding the CLI.
    let (main, model) = match template {
        Template::Game => (
            include_str!("../../../examples/starter.rs").to_owned(),
            None,
        ),
        Template::Hello => (MAIN.to_owned(), None),
        Template::Fish => {
            let source = fs::read_to_string(root.join("examples/fish.rs"))
                .map_err(|e| format!("Cannot read examples/fish.rs ({e})"))?;
            let model = fs::read(root.join("examples/data/reef.glb"))
                .map_err(|e| format!("Cannot read examples/data/reef.glb ({e})"))?;
            (
                source.replace("examples/data/reef.glb", "assets/reef.glb"),
                Some(model),
            )
        }
    };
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
        ("src/main.rs", main.as_str()),
        ("index.html", HTML),
        ("README.md", README),
        (".gitignore", "/target/\n"),
    ] {
        fs::write(path.join(file), content).map_err(|e| format!("{file} ({e})"))?;
    }
    if let Some(model) = model {
        fs::create_dir(path.join("assets")).map_err(|e| e.to_string())?;
        fs::write(path.join("assets/reef.glb"), model).map_err(|e| e.to_string())?;
    }
    println!(
        "Created {}\n  cd {:?}\n  cargo run --release\n\nWeb preview from the Tide3D repository\n  cargo tide web {:?}",
        path.display(),
        path,
        path
    );
    Ok(())
}

// Check one path component at a time, including each generated directory.
// A symlink to a directory is not a directory under symlink_metadata.
fn exists_as(path: &Path, directory: bool) -> Result<bool> {
    match path.symlink_metadata() {
        Ok(m) if (directory && m.is_dir()) || (!directory && m.is_file()) => Ok(true),
        Ok(_) => Err(format!(
            "Refusing link or unexpected file type at {}",
            path.display()
        )),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("Cannot inspect {} ({e})", path.display())),
    }
}

fn ensure_dir(path: &Path) -> Result<()> {
    if !exists_as(path, true)? {
        fs::create_dir(path).map_err(|e| format!("Cannot create {} ({e})", path.display()))?;
    }
    Ok(())
}

fn glb_name(name: &str) -> bool {
    name.strip_suffix(".glb").is_some_and(|stem| {
        stem.split('.').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        })
    })
}

fn write_generated(path: &Path, bytes: &[u8]) -> Result<()> {
    if exists_as(path, false)? {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    fs::File::create_new(path)
        .and_then(|mut f| f.write_all(bytes))
        .map_err(|e| format!("Cannot write {} ({e})", path.display()))
}

// Project previews are snapshots. The HTTP workers use exactly the bytes
// written to the static distribution and never resolve user-supplied paths.
fn package(dir: &Path, out: &Path) -> Result<web::Bundle> {
    let mut bundle = web::Bundle::default();
    for file in ["index.html", "tide3d.js", "tide3d_bg.wasm"] {
        let source = if file == "index.html" { dir } else { out };
        let bytes = bundle.add(file, &source.join(file))?;
        if file == "index.html" {
            write_generated(&out.join(file), bytes)?;
        }
    }
    let src = dir.join("assets");
    let dst = out.join("assets");
    let has_assets = exists_as(&src, true)?;
    // Remove only stale, generated GLBs. Never follow a link or recurse.
    if exists_as(&dst, true)? {
        for entry in fs::read_dir(&dst).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            if entry.file_name().to_str().is_some_and(glb_name) && exists_as(&entry.path(), false)?
            {
                fs::remove_file(entry.path()).map_err(|e| e.to_string())?;
            }
        }
    }
    if has_assets {
        for entry in fs::read_dir(&src).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if !glb_name(&name) || !entry.file_type().map_err(|e| e.to_string())?.is_file() {
                continue;
            }
            let bytes = bundle.add(&format!("assets/{name}"), &entry.path())?;
            ensure_dir(&dst)?;
            write_generated(&dst.join(name), bytes)?;
        }
    }
    Ok(bundle)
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
    let out = dir.join("target/web");
    ensure_dir(&dir.join("target"))?;
    ensure_dir(&out)?;
    for file in ["tide3d.js", "tide3d_bg.wasm"] {
        exists_as(&out.join(file), false)?;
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
    let bundle = package(&dir, &out)?;
    web::listen(port, "/", Some(&bundle))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuses_existing_directories_and_invalid_names() {
        assert!(new(Path::new("src"), Template::Hello).is_err());
        assert!(new(Path::new("invalid!"), Template::Hello).is_err());
        assert!(new(Path::new("99"), Template::Hello).is_err());
        assert!(MAIN.contains("app.run"));
    }

    // Exercise generation and packaging with small stand-ins for bindgen
    // outputs so CLI tests work on hosts without a Wasm toolchain.
    struct Project {
        dir: PathBuf,
        out: PathBuf,
    }
    impl Project {
        fn create(template: &[&str]) -> Self {
            // Parallel tests may observe the same system clock tick.
            use std::sync::atomic::{AtomicUsize, Ordering};
            static SEQUENCE: AtomicUsize = AtomicUsize::new(0);
            let dir = env::temp_dir().join(format!(
                "tide-{}-{}-{}",
                SEQUENCE.fetch_add(1, Ordering::Relaxed),
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            let mut args = vec!["new", dir.to_str().unwrap()];
            args.extend_from_slice(template);
            crate::dispatch(&args).unwrap();
            let out = dir.join("target/web");
            fs::create_dir_all(&out).unwrap();
            fs::write(out.join("tide3d.js"), b"js").unwrap();
            fs::write(out.join("tide3d_bg.wasm"), b"wasm").unwrap();
            Self { dir, out }
        }
    }
    impl Drop for Project {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.dir).unwrap();
        }
    }

    #[test]
    fn hello_remains_a_three_file_site() {
        let project = Project::create(&[]);
        assert_eq!(
            fs::read_to_string(project.dir.join("src/main.rs")).unwrap(),
            MAIN
        );
        package(&project.dir, &project.out).unwrap();
        assert_eq!(fs::read_dir(&project.out).unwrap().count(), 3);
        assert_eq!(
            fs::read_to_string(project.out.join("index.html")).unwrap(),
            HTML
        );
    }

    #[test]
    fn game_starter_shares_the_fixed_step_example() {
        let project = Project::create(&["--example", "game"]);
        let main = fs::read_to_string(project.dir.join("src/main.rs")).unwrap();
        assert_eq!(main, include_str!("../../../examples/starter.rs"));
        assert!(!project.dir.join("assets").exists());
    }

    #[test]
    fn fish_copies_local_glbs_and_removes_stale_outputs() {
        let project = Project::create(&["--example", "fish"]);
        let main = fs::read_to_string(project.dir.join("src/main.rs")).unwrap();
        assert!(main.contains("assets/reef.glb"));
        assert!(!main.contains("examples/data/reef.glb"));
        let assets = project.dir.join("assets");
        let bundled = project.out.join("assets");
        let model = fs::read(assets.join("reef.glb")).unwrap();
        assert_eq!(
            model,
            fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/data/reef.glb"))
                .unwrap()
        );
        fs::write(assets.join("small_fish-2.v1.glb"), b"second").unwrap();
        fs::create_dir(assets.join("nested")).unwrap();
        for name in [
            "nested/fish.glb",
            ".secret.glb",
            "notes.txt",
            "skip me.glb",
            "鱼.glb",
            "a..b.glb",
        ] {
            fs::write(assets.join(name), b"skip").unwrap();
        }
        package(&project.dir, &project.out).unwrap();
        assert_eq!(fs::read_dir(&bundled).unwrap().count(), 2);
        assert_eq!(fs::read(bundled.join("reef.glb")).unwrap(), model);
        fs::remove_file(assets.join("reef.glb")).unwrap();
        package(&project.dir, &project.out).unwrap();
        assert!(!bundled.join("reef.glb").exists());
        assert_eq!(
            fs::read(bundled.join("small_fish-2.v1.glb")).unwrap(),
            b"second"
        );
    }

    #[cfg(unix)]
    #[test]
    fn symbolic_links_cannot_escape_either_assets_directory() {
        use std::os::unix::fs::symlink;
        let project = Project::create(&[]);
        let assets = project.dir.join("assets");
        let bundled = project.out.join("assets");
        let outside = project.dir.join("other");
        fs::create_dir(&outside).unwrap();
        let secret = outside.join("private.glb");
        fs::write(&secret, b"private").unwrap();
        symlink(&outside, &assets).unwrap();
        assert!(package(&project.dir, &project.out).is_err());
        fs::remove_file(&assets).unwrap();
        fs::create_dir(&assets).unwrap();
        symlink(&secret, assets.join("link.glb")).unwrap();
        fs::write(assets.join("private.glb"), b"new").unwrap();
        symlink(&outside, &bundled).unwrap();
        assert!(package(&project.dir, &project.out).is_err());
        fs::remove_file(&bundled).unwrap();
        fs::create_dir(&bundled).unwrap();
        symlink(&secret, bundled.join("private.glb")).unwrap();
        assert!(package(&project.dir, &project.out).is_err());
        fs::remove_file(bundled.join("private.glb")).unwrap();
        package(&project.dir, &project.out).unwrap();
        assert!(!bundled.join("link.glb").exists());
        assert_eq!(fs::read(&secret).unwrap(), b"private");
    }
}
