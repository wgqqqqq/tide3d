# Running Tide3D across hosts

Use a current stable Rust toolchain. The [workspace alias](../.cargo/config.toml) builds the [local runner](../tools/xtask/src/main.rs) with the checked-in lockfile. Run commands from the repository root. The runner uses the standard library and does not install software or change toolchains.

```sh
cargo tide help
cargo tide doctor
```

`doctor` checks Rust, Cargo, wasm-bindgen, NSH, Node, installed Rust targets, the iOS simulator SDK and Android tool paths. It reports missing optional tools. It does not probe live GPUs or launch devices.

| Command | Result |
| --- | --- |
| `cargo tide new ../my-game` | Generate an independent Cargo package with a local engine dependency and the `app` feature. |
| `cargo tide web ../my-game` | Build its `src/main.rs` for Wasm and serve the generated page on port 8044. |
| `cargo tide run desktop hello` | Animate a cube with the built-in host. |
| `cargo tide run desktop orbit` | Fly around a procedural planet. |
| `cargo tide run web orbit --port 8043` | Inspect the draw counts and copy example sources. |
| `cargo tide run desktop` | Open Buoy run in a native window. |
| `cargo tide run desktop island` | Sail without pickups. |
| `cargo tide run desktop reef` | Play an embedded animated GLB. |
| `cargo tide run desktop reef --watch path/to/model.glb` | Replace the GLB as a local file changes. Use a path relative to the repo root or an absolute path. |
| `cargo tide build desktop` | Compile the release island binary to `target/release/examples/`. |
| `cargo tide run web` | Build the WebGPU bundle, start a loopback server and print the mission URL. |
| `cargo tide run web reef --port 0` | Open a free loopback port and print the Reef URL with live GLB updates. |
| `cargo tide build web` | Create a self-contained `target/web/` directory. |
| `cargo tide serve island` | Start the local server using an existing bundle. |
| `cargo tide build ios` | Build `target/mobile/TideIsland.app` for an arm64 iOS simulator. |
| `cargo tide build android` | Create `target/mobile/TideIsland-debug.apk` for an arm64 Vulkan device. |
| `cargo tide run nsh` | Run the [Native Shell example](nsh.md) with the installed NSH CLI. |
| `cargo tide check` | Check formatting, test all workspace targets and core, asset and world doctests, then run Clippy with warnings denied. |
| `cargo tide smoke` | Open the native smoke and replay windows, check asset replacement, and run GPU visibility, skinning and scene checks. |

The optional scene argument is `mission`, `island`, `reef` or `orbit` for desktop and WebGPU. Desktop also accepts `hello`. Both mobile commands support `mission` or `island`. All four hosts default to `mission` through the CLI. The lower-level island example and mobile shell scripts retain free sailing by default. Mobile builds require the [platform toolchains](mobile.md) and a POSIX shell. The runner only builds packages. Device selection and installation remain separate.

## Standalone projects

Run `cargo tide new ../my-game` from the checkout, then `cargo run --release` in the new project. Project paths for `new` and `web` are relative to the invoking directory. Use a new directory name starting with an ASCII letter. Existing directories are never overwritten. The manifest points at this checkout and the binary is named `tide_app`.

After installing the Web tools below, run `cargo tide web ../my-game --port 0` from the checkout. Keep the first canvas in `index.html` and size it with CSS. Restart the command to rebuild after changes. This server exposes only `index.html`, `tide3d.js` and `tide3d_bg.wasm` from the project's `target/web`. The entry point works on desktop and WebGPU. The mobile packages still use the island hosts.

## Web development

Install the matching CLI once. You can also set `WASM_BINDGEN` to an executable path or place it under `target/tools/`.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
cargo tide run web
```

Follow the printed URL in a browser with WebGPU support. The default port is 8042. Set `--port 0` for a free port or choose another port with `--port 8080`. Stop the server with Ctrl+C. While it is running, `cargo tide build web` in another terminal updates the files for the next browser refresh.

| Local route | Scene |
| --- | --- |
| [/?mission](http://127.0.0.1:8042/?mission) | Collect three buoys and dock. |
| [/?mission&cull](http://127.0.0.1:8042/?mission&cull) | Request indirect rendering. Inspect `document.querySelector('canvas').dataset.culling` for the effective mode. |
| [/](http://127.0.0.1:8042/) | Sail freely. |
| [/orbit.html](http://127.0.0.1:8042/orbit.html) | Compare indirect and direct instancing. |
| [/reef.html](http://127.0.0.1:8042/reef.html) | Adjust the model pose, animation speed and camera. |
| [/reef.html?watch](http://127.0.0.1:8042/reef.html?watch) | Watch the development GLB and keep the last accepted revision on error. |

The local server binds to 127.0.0.1 and serves only the twelve known bundle paths using GET and HEAD. It reads `reef.glb` from `examples/data/` and checks file length and modification time before reusing its cached bytes. Replacing the file while preserving both fields can require a server restart. The WebGPU client uses conditional requests with an ETag. Other files come from `target/web/`. A separate static deployment uses the copy of the model inside that directory. Use HTTPS outside localhost. The browser tests are described in [web parity](../tools/web-parity.md).

The runner selects Cargo via `TIDE_CARGO`, then `rustup which cargo`, then the Cargo executable in its environment. Native desktop and browser builds explicitly use the repository's `target/` directory. `cargo tide check` honors the selected Cargo's existing cache settings.
