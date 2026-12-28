//! A static dev host bound only to loopback. The whitelist contains the full
//! web distribution. Development versions of the GLB are read on demand.
use super::{Result, Scene, cargo, output, run, tool};
use std::{
    collections::HashMap,
    env,
    ffi::OsString,
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    io::{self, BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::Path,
    sync::{Arc, Mutex},
    thread,
    time::{Duration, SystemTime},
};
pub const EXPECTED: &str = "wasm-bindgen 0.2.130";
pub const INSTALL: &str = "Install with cargo install wasm-bindgen-cli --version 0.2.130 --locked";
const FILES: &[&str] = &[
    "index.html",
    "expedition.html",
    "relay.html",
    "lagoon.html",
    "lagoon.css",
    "lagoon.js",
    "orbit.html",
    "orbit.css",
    "orbit.js",
    "island.css",
    "island.js",
    "reef.css",
    "reef.js",
    "reef.html",
    "reef.glb",
    "tide3d.js",
    "tide3d_bg.wasm",
];
pub fn bindgen() -> OsString {
    if let Some(value) = env::var_os("WASM_BINDGEN") {
        return value;
    }
    let local = Path::new("target/tools").join(format!("wasm-bindgen{}", env::consts::EXE_SUFFIX));
    if local.is_file() {
        local.into_os_string()
    } else {
        "wasm-bindgen".into()
    }
}
pub fn build() -> Result<()> {
    let cli = bindgen();
    if output(tool(&cli, &["--version"])).as_deref() != Some(EXPECTED) {
        return Err(INSTALL.into());
    }
    run(&mut cargo(&[
        "build",
        "-p",
        "tide3d-web",
        "--release",
        "--target",
        "wasm32-unknown-unknown",
        "--target-dir",
        "target",
    ]))?;
    let out = Path::new("target/web");
    fs::create_dir_all(out).map_err(|e| e.to_string())?;
    run(&mut tool(
        cli,
        &[
            "--target",
            "web",
            "--no-typescript",
            "--out-name",
            "tide3d",
            "--out-dir",
            "target/web",
            "target/wasm32-unknown-unknown/release/tide3d_web.wasm",
        ],
    ))?;
    for &file in FILES {
        let src = match file {
            "tide3d.js" | "tide3d_bg.wasm" => continue,
            "reef.glb" => "examples/data",
            _ => "examples/web",
        };
        fs::copy(Path::new(src).join(file), out.join(file))
            .map_err(|e| format!("Copy {file} ({e})"))?;
    }
    println!("Web build ready in target/web. Run cargo tide serve");
    Ok(())
}
fn route<'a>(path: &'a str, project: Option<&Bundle>) -> Option<(&'a str, &'static str)> {
    let req = path.split('?').next()?.strip_prefix('/')?;
    let req = if req.is_empty() { "index.html" } else { req };
    let allowed = match project {
        Some(bundle) => bundle.0.contains_key(req),
        None => FILES.contains(&req),
    };
    if !allowed {
        return None;
    }
    let mime = match req.rsplit_once('.')?.1 {
        "js" => "text/javascript; charset=utf-8",
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "wasm" => "application/wasm",
        "glb" => "model/gltf-binary",
        _ => return None,
    };
    Some((req, mime))
}
fn fail(stream: &mut TcpStream, status: &str) -> io::Result<()> {
    write!(
        stream,
        "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
    )
}
// Only the development GLB is polled. Share its immutable bytes across
// workers and do not hold the lock while writing to a slow client.
struct FileVersion {
    modified: SystemTime,
    etag: String,
    bytes: Vec<u8>,
}
type Watched = Mutex<Option<Arc<FileVersion>>>;

#[derive(Default)]
pub(super) struct Bundle(HashMap<String, Arc<FileVersion>>);
impl Bundle {
    pub(super) fn add(&mut self, name: &str, source: &Path) -> Result<&[u8]> {
        let file = read_file(source, None)
            .map_err(|e| format!("Cannot bundle {} ({e})", source.display()))?;
        Ok(&self.0.entry(name.to_owned()).or_insert(file).bytes)
    }
}

fn read_file(path: &Path, cache: Option<&Watched>) -> io::Result<Arc<FileVersion>> {
    const MAX: u64 = 128 * 1024 * 1024;
    let mut guard = cache.map(|entry| entry.lock().unwrap());
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() || meta.len() > MAX {
        return Err(io::Error::other("expected regular file up to 128 MiB"));
    }
    let modified = meta.modified()?;
    if let Some(Some(file)) = guard.as_deref()
        && file.modified == modified
        && file.bytes.len() as u64 == meta.len()
    {
        return Ok(file.clone());
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    let mut file = fs::File::open(path)?;
    (&mut file).take(MAX + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != meta.len() || file.metadata()?.modified()? != modified {
        return Err(io::Error::other("file changed during read"));
    }
    let mut hash = DefaultHasher::new();
    bytes.hash(&mut hash);
    let file = Arc::new(FileVersion {
        modified,
        etag: format!("\"{:x}\"", hash.finish()),
        bytes,
    });
    if let Some(entry) = guard.as_deref_mut() {
        *entry = Some(file.clone());
    }
    Ok(file)
}
fn send(mut stream: TcpStream, glb: &Watched, project: Option<&Bundle>) -> io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(3)))?;
    stream.set_write_timeout(Some(Duration::from_secs(8)))?;
    let mut req = String::new();
    let mut input = BufReader::new((&stream).take(16384));
    while !req.ends_with("\r\n\r\n") {
        if input.read_line(&mut req)? == 0 {
            return fail(&mut stream, "400 Bad Request");
        }
    }
    let mut lines = req.lines();
    let mut words = lines.next().unwrap_or_default().split_whitespace();
    let method = words.next().unwrap_or_default();
    if !matches!(method, "GET" | "HEAD") {
        return fail(&mut stream, "405 Method Not Allowed");
    }
    let Some((name, mime)) = route(words.next().unwrap_or_default(), project) else {
        return fail(&mut stream, "404 Not Found");
    };
    let file = match project {
        Some(bundle) => bundle.0[name].clone(),
        None => {
            let watched = name == "reef.glb";
            let source = if watched {
                "examples/data"
            } else {
                "target/web"
            };
            let Ok(file) = read_file(&Path::new(source).join(name), watched.then_some(glb)) else {
                return fail(&mut stream, "404 Not Found");
            };
            file
        }
    };
    let etag = &file.etag;
    let bytes = &file.bytes;
    let unchanged = lines
        .filter_map(|line| line.split_once(':'))
        .any(|(k, v)| k.eq_ignore_ascii_case("if-none-match") && v.trim() == etag);
    let status = if unchanged {
        "304 Not Modified"
    } else {
        "200 OK"
    };
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nETag: {etag}\r\nCache-Control: no-cache\r\nConnection: close\r\nX-Content-Type-Options: nosniff\r\nContent-Length: {}\r\n\r\n",
        bytes.len()
    )?;
    if !unchanged && method == "GET" {
        stream.write_all(bytes)?;
    }
    Ok(())
}
pub fn serve(scene: Scene, port: u16) -> Result<()> {
    if FILES
        .iter()
        .any(|f| !Path::new("target/web").join(f).is_file())
    {
        return Err("Web build missing. Run cargo tide build web".into());
    }
    listen(port, scene.url(), None)
}
pub fn listen(port: u16, url: &str, project: Option<&Bundle>) -> Result<()> {
    let listener = TcpListener::bind(("127.0.0.1", port))
        .map_err(|e| format!("Cannot listen on loopback port {port} ({e}). Try --port 0"))?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    println!("Tide3D  http://{addr}{url}   (Ctrl+C to stop)");
    let glb = Watched::default();
    thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                for connection in listener.incoming() {
                    match connection {
                        Ok(stream) => {
                            let _ = send(stream, &glb, project);
                        }
                        Err(e) => {
                            eprintln!("Listener stopped ({e})");
                            break;
                        }
                    }
                }
            });
        }
    });
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn watched_file_is_only_read_once_until_changed() {
        let cache = Watched::default();
        let read = || {
            read_file(
                Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.toml")),
                Some(&cache),
            )
            .unwrap()
        };
        let first = read();
        let duplicate = read();
        assert!(Arc::ptr_eq(&first, &duplicate));
        assert!(first.etag.starts_with('"'));
        assert!(!first.bytes.is_empty());
        assert!(read_file(Path::new("."), None).is_err());
    }
    #[test]
    fn project_routes_are_exact_and_separate_from_workspace_routes() {
        let mut bundle = Bundle::default();
        let source = Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.toml"));
        for name in ["index.html", "assets/reef.glb"] {
            bundle.add(name, source).unwrap();
        }
        let project = Some(&bundle);
        assert_eq!(route("/", project).unwrap().0, "index.html");
        assert_eq!(
            route("/assets/reef.glb?rev=2", project),
            Some(("assets/reef.glb", "model/gltf-binary"))
        );
        assert!(route("/assets/reef.glb", None).is_none());
        for path in [
            "/reef.glb",
            "/lagoon.html",
            "/assets/other.glb",
            "/assets//reef.glb",
            "/assets/../reef.glb",
            "/assets/%2e%2e/reef.glb",
            "/assets%2freef.glb",
            r"/assets\reef.glb",
            "/assets/reef.glb/",
            "/Cargo.toml",
        ] {
            assert!(route(path, project).is_none(), "{path}");
        }
    }

    #[test]
    fn only_bundle_files_are_served() {
        for path in [
            "/../Cargo.toml",
            "/examples/data/reef.glb",
            "//index.html",
            "/%2e%2e/",
            "/index.html/",
            "/favicon.ico",
        ] {
            assert!(route(path, None).is_none());
        }
        assert_eq!(route("/?mission", None).unwrap().0, "index.html");
        assert_eq!(
            route("/tide3d_bg.wasm?v=2", None).unwrap().1,
            "application/wasm"
        );
        for name in ["lagoon.html", "lagoon.js", "lagoon.css"] {
            assert!(FILES.contains(&name));
        }
        for name in FILES {
            assert!(route(&format!("/{name}"), None).is_some());
        }
    }
}
