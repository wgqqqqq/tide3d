# Running Tide3D across hosts

Use a current stable Rust toolchain. The [workspace alias](../.cargo/config.toml) builds the [local runner](../tools/xtask/src/main.rs) with the checked-in lockfile. Run commands from the repository root. The runner uses the standard library and does not install software or change toolchains.

```sh
cargo tide help
cargo tide doctor
```

`doctor` checks Rust, Cargo, wasm-bindgen, NSH, Node, installed Rust targets, the iOS simulator SDK and Android tool paths. It reports missing optional tools. It does not probe live GPUs or launch devices.

| Command | Result |
| --- | --- |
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
| `cargo tide check` | Check formatting, test all workspace targets and both runtime doctests, then run Clippy with warnings denied. |
| `cargo tide smoke` | Open the native smoke and replay windows, check asset replacement, and run GPU visibility and skinning checks. |

The optional scene argument is `mission`, `island` or `reef` for desktop and WebGPU. Both mobile commands support `mission` or `island`. All four hosts default to `mission` through the CLI. The lower-level island example and mobile shell scripts retain free sailing by default. Mobile builds require the [platform toolchains](mobile.md) and a POSIX shell. The runner only builds packages. Device selection and installation remain separate.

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
| [/reef.html](http://127.0.0.1:8042/reef.html) | Adjust the model pose, animation speed and camera. |
| [/reef.html?watch](http://127.0.0.1:8042/reef.html?watch) | Watch the development GLB and keep the last accepted revision on error. |

The local server binds to 127.0.0.1 and serves only the nine known bundle paths using GET and HEAD. It reads `reef.glb` from `examples/data/` and checks file length and modification time before reusing its cached bytes. Replacing the file while preserving both fields can require a server restart. The WebGPU client uses conditional requests with an ETag. Other files come from `target/web/`. A separate static deployment uses the copy of the model inside that directory. Use HTTPS outside localhost. The browser tests are described in [web parity](../tools/web-parity.md).

The runner selects Cargo via `TIDE_CARGO`, then `rustup which cargo`, then the Cargo executable in its environment. Native desktop and browser builds explicitly use the repository's `target/` directory. `cargo tide check` honors the selected Cargo's existing cache settings.
