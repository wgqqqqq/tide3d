//! Small workspace frontend. Leave compilation, linking and signing to the
//! platform tools and keep their stdout, stderr and exit status visible.
#![forbid(unsafe_code)]
mod project;
mod web;
use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    process::{Command, ExitCode},
};
type Result<T> = std::result::Result<T, String>;
const HELP: &str = "Tide3D  /  cargo tide

  starter [--host macos|web]       Render the game template to a PNG offscreen
  new PATH --lang ts|js             Create a portable game
  new PATH [--example hello|fish|game]  Create a standalone Rust scene
  web PATH [--port N]              Build and preview a generated project
  run desktop hello|orbit|lagoon   Run a native app example
  run web orbit|lagoon [--port N]  Run an example in a WebGPU browser
  doctor                           Inspect available toolchains
  play [ENTRY] [--platform NAME]   Run one JS/TS game on web, desktop, ios or android
  build [ENTRY] --platform NAME    Package a JS/TS game without launching
  build --platform ios|android ENTRY --device   Build for physical hardware
  verify alpha-1                   Check the game, fault and repair on macOS and Web
  simulate [--headless] [--json]   Run a fixed-step TS game and archive its inputs
  inspect scene|materials --run ID [--tick N] [--json]
  screenshot --run ID [--tick N] [--camera player] [--json]
  profile [--run ID] [--frames N] [--json]
  simulate --help                  Show Agent options and defaults
  run desktop [mission|island|reef] Run a native window (mission by default)
  run web [mission|island|reef]     Build and serve on loopback, optional --port N
  serve [scene] [--port N]         Serve an existing web build, including lagoon
  build desktop|web                Compile the examples
  build android|ios compare        Package the prepared three.js comparison scenes
  build android|ios [mission|island|expedition|aurora]  Build a debug APK or iOS simulator app
  run nsh                          Launch the Native Shell reef app
  check                            Run CPU tests and workspace lints
  smoke                            Exercise native replays, assets and GPU checks
  compare [--port N]               Build and serve local three.js comparisons
  run desktop instancing_scatter|performance_renderbundle|lights_dynamic   Use prepared geometry
  bench examples                   Capture isolated Chrome frame, memory and image data
  run desktop frontier|school      Stream terrain or animate a school of fish
  run desktop|web aurora           Collect six crystals with an animated robot
  bench aurora                     Test pages, HDR, characters, hosts and Aurora
  run desktop|web relay            Drive the streaming forest road and collect 12 gems
  run desktop|web atoll            Dive for pearls with a school of 10,000 fish
  bench horizon                    Test regions, terrain, actors, physics and Atoll
  bench regions|terrain|actors|playground  Run a single subsystem check
  run desktop|web expedition       Explore the forest trail with WASD, Shift and Space
  bench engine                     Check ECS, gameplay, paging, rendering and Expedition
  bench ecs|gameplay|paging        Run a single simulation or streaming check
  bench pipeline                   Compare direct and GPU color on prepared Sponza
  bench runtime                    Run the game loop, streaming and GPU crowd checks
  bench streaming|crowd            Run just one runtime check
  bench architecture|meshlets      Run a prepared Intel Sponza benchmark
  bench million                    Run both million-instance release benchmarks

  Use cargo tide run desktop reef --watch PATH to reload a local GLB.
  On the web dev server Reef watches examples/data/reef.glb.";

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
enum Scene {
    Aurora,
    Atoll,
    Relay,
    Expedition,
    Lagoon,
    Orbit,
    Island,
    Mission,
    Reef,
}
impl Scene {
    fn parse(s: &str) -> Result<Self> {
        match s {
            "aurora" => Ok(Self::Aurora),
            "atoll" => Ok(Self::Atoll),
            "relay" => Ok(Self::Relay),
            "expedition" => Ok(Self::Expedition),
            "lagoon" => Ok(Self::Lagoon),
            "orbit" => Ok(Self::Orbit),
            "island" => Ok(Self::Island),
            "mission" => Ok(Self::Mission),
            "reef" => Ok(Self::Reef),
            _ => Err(format!("Unknown scene {s}")),
        }
    }
    fn url(self) -> &'static str {
        match self {
            Self::Aurora => "/expedition.html?aurora",
            Self::Atoll => "/expedition.html?atoll",
            Self::Relay => "/relay.html",
            Self::Expedition => "/expedition.html",
            Self::Lagoon => "/lagoon.html",
            Self::Orbit => "/orbit.html",
            Self::Island => "/",
            Self::Mission => "/?mission",
            Self::Reef => "/reef.html?watch",
        }
    }
}
fn scene_port(args: &[&str]) -> Result<(Scene, u16)> {
    let (scene, remaining) = match args {
        [s, rest @ ..] if *s != "--port" => (Scene::parse(s)?, rest),
        _ => (Scene::Mission, args),
    };
    let port = match remaining {
        [] => 8042,
        ["--port", n] => n.parse().map_err(|_| "Expected a port in 0..65535")?,
        _ => return Err("Expected [scene] [--port N]".into()),
    };
    Ok((scene, port))
}

fn output(mut c: Command) -> Option<String> {
    let o = c.output().ok()?;
    o.status
        .success()
        .then(|| String::from_utf8_lossy(&o.stdout).trim().to_owned())
}
fn tool(cmd: impl AsRef<std::ffi::OsStr>, args: &[&str]) -> Command {
    let mut c = Command::new(cmd);
    c.args(args);
    c
}
fn run(cmd: &mut Command) -> Result<()> {
    let status = cmd
        .status()
        .map_err(|e| format!("Failed to start {:?} ({e})", cmd.get_program()))?;
    if !status.success() {
        return Err(format!("{cmd:?} exited with {status}"));
    }
    Ok(())
}
fn cargo_path() -> OsString {
    env::var_os("TIDE_CARGO")
        .or_else(|| output(tool("rustup", &["which", "cargo"])).map(Into::into))
        .unwrap_or_else(|| env::var_os("CARGO").unwrap_or_else(|| "cargo".into()))
}
fn cargo(args: &[&str]) -> Command {
    let mut cmd = tool(cargo_path(), args);
    cmd.arg("--locked");
    cmd
}
fn example_args(name: &str) -> Vec<&str> {
    let mut args = vec![
        "run",
        "--release",
        "--target-dir",
        "target",
        "--example",
        name,
    ];
    match name {
        "hello"
        | "aurora"
        | "atoll"
        | "relay"
        | "expedition"
        | "orbit"
        | "school"
        | "frontier"
        | "lagoon"
        | "geometry_cube"
        | "instancing_dynamic"
        | "instancing_raycast"
        | "instancing_scatter"
        | "performance_renderbundle"
        | "lights_dynamic" => args.extend(["--features", "app"]),
        "expedition_check" | "aurora_check" | "atoll_check" => args.extend(["--features", "app"]),
        "virtual_geometry" | "characters" | "model_check" | "crowd" | "actors" | "architecture" => {
            args.extend(["--features", "models"])
        }
        _ => {}
    }
    args
}
fn example(name: &str, args: &[&str]) -> Result<()> {
    run(cargo(&example_args(name)).arg("--").args(args))
}
fn doctor() {
    let mut ios = tool("xcrun", &["--sdk", "iphonesimulator", "--show-sdk-version"]);
    let xcode = Path::new("/Applications/Xcode.app/Contents/Developer");
    if env::var_os("DEVELOPER_DIR").is_none() && xcode.is_dir() {
        ios.env("DEVELOPER_DIR", xcode);
    }
    for (name, c) in [
        ("Rust", tool("rustc", &["--version"])),
        ("Cargo", tool(cargo_path(), &["--version"])),
        ("Web bindings", tool(web::bindgen(), &["--version"])),
        ("NSH", tool("nsh", &["--version"])),
        ("Node tests", tool("node", &["--version"])),
        ("iOS simulator SDK", ios),
    ] {
        println!(
            "{name:20} {}",
            output(c).unwrap_or_else(|| "unavailable".into())
        );
    }
    let installed = output(tool("rustup", &["target", "list", "--installed"])).unwrap_or_default();
    for target in [
        "wasm32-unknown-unknown",
        "aarch64-apple-ios",
        "aarch64-apple-ios-sim",
        "aarch64-linux-android",
    ] {
        if installed.lines().any(|line| line == target) {
            println!("Installed           {target}");
        } else {
            println!("To install          rustup target add {target}");
        }
    }
    let sdk = env::var_os("ANDROID_HOME")
        .or_else(|| env::var_os("ANDROID_SDK_ROOT"))
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Android/sdk")));
    let android = sdk.is_some_and(|p| {
        p.join("platforms/android-35/android.jar").is_file()
            && {
                let tools = p
                    .join("build-tools")
                    .join(env::var_os("ANDROID_BUILD_TOOLS").unwrap_or_else(|| "36.0.0".into()));
                ["aapt2", "zipalign", "apksigner"]
                    .iter()
                    .all(|tool| tools.join(tool).is_file())
            }
            && env::var_os("ANDROID_NDK_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| p.join("ndk/27.2.12479018"))
                .is_dir()
    });
    println!(
        "Android SDK + NDK   {}",
        if android {
            "found"
        } else {
            "check docs/mobile.md"
        }
    );
    if output(tool(web::bindgen(), &["--version"])).as_deref() != Some(web::EXPECTED) {
        println!("{}", web::INSTALL);
    }
}
fn dispatch(args: &[&str]) -> Result<()> {
    match args {
        [] | ["help" | "--help" | "-h"] => {
            println!("{HELP}");
            Ok(())
        }
        ["new", path, "--lang", lang @ ("js" | "ts")] if !path.is_empty() => run(&mut tool(
            "node",
            &["tools/three/native/new.mjs", path, lang],
        )),
        ["new", path, rest @ ..] if !path.is_empty() => {
            let template = match rest {
                [] | ["--example", "hello"] => project::Template::Hello,
                ["--example", "game"] => project::Template::Game,
                ["--example", "fish"] => project::Template::Fish,
                _ => {
                    return Err(
                        "Expected new PATH [--lang ts|js | --example hello|fish|game]".into(),
                    );
                }
            };
            project::new(Path::new(path), template)
        }
        ["web", path] if !path.is_empty() => project::serve(Path::new(path), 8044),
        ["web", path, "--port", n] if !path.is_empty() => project::serve(
            Path::new(path),
            n.parse().map_err(|_| "Expected port 0..65535")?,
        ),
        [
            "run",
            "desktop",
            name @ ("hello"
            | "aurora"
            | "atoll"
            | "relay"
            | "expedition"
            | "orbit"
            | "school"
            | "frontier"
            | "lagoon"
            | "geometry_cube"
            | "instancing_dynamic"
            | "instancing_raycast"
            | "instancing_scatter"
            | "performance_renderbundle"
            | "lights_dynamic"),
        ] => example(name, &[]),
        ["bench", "examples"] | ["compare"] | ["compare", "--port", _] => {
            let port = match args {
                [_, _, value] => value.parse::<u16>().map_err(|_| "Expected port 0..65535")?,
                _ => 8047,
            };
            web::build()?;
            run(&mut tool("node", &["tools/compare/prepare.mjs"]))?;
            if args[0] == "compare" {
                run(&mut tool(
                    "node",
                    &["tools/compare/serve.mjs", &port.to_string()],
                ))
            } else {
                run(&mut tool("node", &["tools/compare/bench.mjs"]))?;
                run(&mut tool("node", &["tools/compare/report.mjs"]))
            }
        }
        ["bench", "meshlets"] => example("meshlets", &["--sponza"]),
        ["bench", "pipeline"] => example("architecture", &["--pipeline"]),
        ["bench", "aurora"] => {
            for name in [
                "virtual_geometry",
                "modern",
                "characters",
                "platform",
                "aurora_check",
            ] {
                example(name, &[])?;
            }
            Ok(())
        }
        ["bench", "horizon"] => {
            for example_name in ["regions", "terrain", "actors", "playground", "atoll_check"] {
                example(example_name, &[])?;
            }
            Ok(())
        }
        ["bench", "engine"] => {
            example("ecs", &[])?;
            example("gameplay", &[])?;
            example("paging", &[])?;
            example("model_check", &["--runtime"])?;
            example("expedition_check", &[])
        }
        [
            "bench",
            name @ ("regions" | "terrain" | "actors" | "playground" | "ecs" | "gameplay" | "paging"
            | "architecture" | "streaming" | "crowd"),
        ] => example(name, &[]),
        ["bench", "runtime"] => {
            example("frontier", &["--check"])?;
            example("streaming", &[])?;
            example("meshlets", &["--reef"])?;
            example("model_check", &["--runtime"])?;
            example("crowd", &[])
        }
        ["bench", "million"] => {
            example("million", &[])?;
            example("million_scene", &[])
        }
        ["play", ..] | ["build", "--platform", ..] | ["build", _, "--platform", _, ..] => {
            run(Command::new("node")
                .env("CARGO", cargo_path())
                .arg("tools/three/native/game.mjs")
                .args(args))
        }
        ["starter", rest @ ..] => run(Command::new("node")
            .env("CARGO", cargo_path())
            .arg("tools/three/native/first-frame.mjs")
            .args(rest)),
        ["verify", "alpha-1"] => run(Command::new("node")
            .env("CARGO", cargo_path())
            .arg("tools/agent/verify.mjs")),
        ["doctor"] => {
            doctor();
            Ok(())
        }
        ["run", "desktop"] | ["run", "desktop", "mission"] => example("island", &["--mission"]),
        ["run", "desktop", "island"] => example("island", &[]),
        ["run", "desktop", "reef"] => example("island", &["--reef"]),
        ["run", "desktop", "reef", "--watch", path] => example("island", &["--watch-reef", path]),
        ["run", "nsh"] => run(&mut tool("nsh", &["run", "examples/nsh-reef"])),
        ["run", "web", rest @ ..] | ["serve", rest @ ..] => {
            let (scene, port) = scene_port(rest)?;
            if args[0] == "run" {
                web::build()?;
            }
            web::serve(scene, port)
        }
        ["build", "web"] => web::build(),
        ["build", "desktop"] => run(&mut cargo(&[
            "build",
            "--release",
            "--target-dir",
            "target",
            "--example",
            "island",
        ])),
        ["build", target @ ("android" | "ios"), rest @ ..] => {
            let scene = match rest {
                [] => "mission",
                [scene @ ("mission" | "island" | "expedition" | "aurora")] => *scene,
                ["compare"] => "compare",
                _ => {
                    return Err("Expected mission, island, expedition, aurora or compare".into());
                }
            };
            run(Command::new("sh")
                .arg(format!("examples/mobile/build-{target}.sh"))
                .env("CARGO", cargo_path())
                .env("TIDE_SCENE", scene))
        }
        ["check"] => {
            run(&mut tool(cargo_path(), &["fmt", "--all", "--", "--check"]))?;
            run(&mut cargo(&[
                "test",
                "--workspace",
                "--all-features",
                "--all-targets",
            ]))?;
            run(&mut cargo(&[
                "test",
                "--doc",
                "-p",
                "tide3d-core",
                "-p",
                "tide3d-world",
                "-p",
                "tide3d-assets",
            ]))?;
            run(
                cargo(&["clippy", "--workspace", "--all-features", "--all-targets"])
                    .args(["--", "-D", "warnings"]),
            )
        }
        ["smoke"] => {
            for mode in ["--smoke", "--replay", "--mission-replay", "--reef-smoke"] {
                example("island", &[mode])?;
            }
            for name in [
                "asset_check",
                "cull_check",
                "skin_check",
                "driven_check",
                "scene_check",
                "light_check",
                "model_check",
            ] {
                example(name, &[])?;
            }
            example("driven_check", &["--direct-only"])?;
            example("light_check", &["--direct-only"])
        }
        _ => Err(format!("Unknown command {}\n{HELP}", args.join(" "))),
    }
}
fn main() -> ExitCode {
    let mut args: Vec<_> = env::args().skip(1).collect();
    // Project paths are relative to the invoking shell, even in a workspace member.
    if let [op, path, ..] = args.as_mut_slice()
        && matches!(op.as_str(), "web" | "new")
        && !path.is_empty()
    {
        let Ok(full) = std::path::absolute(&*path) else {
            eprintln!("Cannot resolve project path {path}");
            return ExitCode::FAILURE;
        };
        *path = full.to_string_lossy().into_owned();
    }
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    if let Err(e) = env::set_current_dir(root) {
        eprintln!("Cannot locate workspace ({e})");
        return ExitCode::FAILURE;
    }
    // Keep the Agent's JSON stdout and exit codes, including archived diagnostic failures.
    if matches!(
        args.first().map(String::as_str),
        Some("simulate" | "inspect" | "screenshot" | "profile")
    ) {
        return match Command::new("node")
            .env("CARGO", cargo_path())
            .arg("tools/agent/cli.mjs")
            .args(args)
            .status()
        {
            Ok(status) => ExitCode::from(status.code().unwrap_or(1) as u8),
            Err(error) => {
                eprintln!("Cannot start the Agent CLI with Node ({error})");
                ExitCode::FAILURE
            }
        };
    }
    if let Err(e) = dispatch(&args.iter().map(String::as_str).collect::<Vec<_>>()) {
        eprintln!("{e}");
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parse_scene_and_port() {
        assert_eq!(
            scene_port(&["aurora"]).unwrap().0.url(),
            "/expedition.html?aurora"
        );
        assert_eq!(scene_port(&[]).unwrap(), (Scene::Mission, 8042));
        assert_eq!(scene_port(&["--port", "0"]).unwrap(), (Scene::Mission, 0));
        assert_eq!(
            scene_port(&["reef", "--port", "8001"]).unwrap(),
            (Scene::Reef, 8001)
        );
        assert_eq!(scene_port(&["orbit"]).unwrap(), (Scene::Orbit, 8042));
        assert_eq!(
            scene_port(&["expedition"]).unwrap().0.url(),
            "/expedition.html"
        );
        assert_eq!(scene_port(&["relay"]).unwrap().0.url(), "/relay.html");
        assert_eq!(
            scene_port(&["atoll"]).unwrap().0.url(),
            "/expedition.html?atoll"
        );
        assert_eq!(Scene::Orbit.url(), "/orbit.html");
        assert_eq!(
            scene_port(&["lagoon", "--port", "0"]).unwrap(),
            (Scene::Lagoon, 0)
        );
        assert_eq!(Scene::Lagoon.url(), "/lagoon.html");
        for args in [
            &["unknown"][..],
            &["--port"],
            &["--port", "65536"],
            &["reef", "--port", "1", "extra"],
        ] {
            assert!(scene_port(args).is_err());
        }
    }
    #[test]
    fn release_examples_select_their_features() {
        for name in [
            "million",
            "million_scene",
            "frontier",
            "school",
            "crowd",
            "meshlets",
            "streaming",
            "geometry_cube",
            "instancing_dynamic",
            "instancing_raycast",
            "instancing_scatter",
            "performance_renderbundle",
            "lights_dynamic",
            "architecture",
            "lagoon",
            "model_check",
            "light_check",
            "atoll",
            "atoll_check",
            "relay",
            "aurora",
            "aurora_check",
            "virtual_geometry",
            "modern",
            "characters",
            "platform",
            "actors",
            "regions",
            "playground",
            "terrain",
            "expedition",
            "expedition_check",
            "ecs",
            "gameplay",
            "paging",
        ] {
            let args = example_args(name);
            assert_eq!(
                &args[..6],
                [
                    "run",
                    "--release",
                    "--target-dir",
                    "target",
                    "--example",
                    name
                ]
            );
            let expected: &[&str] = match name {
                "geometry_cube"
                | "instancing_dynamic"
                | "instancing_raycast"
                | "instancing_scatter"
                | "performance_renderbundle"
                | "lights_dynamic"
                | "school"
                | "frontier"
                | "lagoon"
                | "expedition"
                | "expedition_check"
                | "atoll"
                | "relay"
                | "atoll_check"
                | "aurora"
                | "aurora_check" => &["--features", "app"],
                "architecture" | "crowd" | "model_check" | "actors" | "virtual_geometry"
                | "characters" => &["--features", "models"],
                _ => &[],
            };
            assert_eq!(&args[6..], expected);
        }
    }
    #[test]
    fn wrong_targets_never_launch_a_host() {
        for args in [
            &["build", "ios", "reef"][..],
            &["run", "desktop", "mission", "--watch", "123"],
            &["build", "web", "extra"],
            &["new", "test", "--lang", "unknown"],
            &["new", "test", "--lang"],
            &["new", "test", "--example", "unknown"],
            &["new", "test", "--example"],
            &["run", "desktop", "lagoon", "--port", "8042"],
            &["bench", "other"],
            &["bench", "examples", "extra"],
            &["compare", "--port", "70000"],
            &["bench", "million", "extra"],
        ] {
            assert!(dispatch(args).is_err());
        }
    }
}
