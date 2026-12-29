# Embed an animated scene in Native Shell

[The Reef example](../examples/nsh-reef/src/lib.rs) is a Rust UI for NSH 0.11. Its GPU view owns a Tide3D scene. Buttons around the view change the camera, pause the clip and remove or recreate the view. The model is the same embedded [GLB](../examples/data/reef.glb) used by the standalone example.

## Run the app

Use a Rust toolchain and the NSH 0.11 CLI. Run these commands from the repository root.

```sh
nsh check examples/nsh-reef
nsh run examples/nsh-reef
```

Press **暂停** to freeze the fish. **左转** and **右转** orbit the camera even while playback is paused. Press **继续** to resume. **卸载** removes the GPU view, and **挂载** constructs a fresh view. The surrounding UI keeps the yaw and pause controls across mounts. A fresh model starts at time zero.

For an adapter check without a full NSH app, run the [offscreen example](../examples/offscreen.rs) with an available GPU.

```sh
cargo run --locked --features nsh --example offscreen -- coast.png
```

This test constructs two independent renderers through the NSH factory, then compares eight animation frames to direct rendering while pausing, rotating, resuming, remounting and resizing. Native window creation, display scheduling and compositor presentation require the app.

## Implement a scene

Enable the `nsh` feature of `tide3d`. The [adapter](../src/nsh.rs) implements `nsh_gpu::GpuRenderer`. Use `View` for a static box snapshot. For animated models implement `MeshScene` on an owned, thread-safe type.

| Method | Responsibility |
| --- | --- |
| `meshes()` | Borrow the current mesh slice. Keep indices, vertex counts and shared texture handles stable between uploads. |
| `sample(seconds)` | Update the model for an absolute time. The model chooses whether the clip loops, clamps or follows another policy. |
| `camera(yaw, aspect)` | Return a perspective camera for the current yaw in radians and width divided by height. |

Pass a factory to `gpu_view().renderer(...)` using `nsh_gpu::GpuViewExt`. Each factory invocation creates an independent model and returns `MeshView::new(scene)`. NSH supplies the device, frame target and command encoder, and submits the encoded commands. The view never presents or waits for the GPU.

Bind `yaw` or `paused` using `.prop(...)` or `.bind_animated_prop(...)`. The latter sends numeric changes to the renderer directly. Pause accepts a boolean or a number at least 0.5. Removing a prop restores its default of zero radians or running playback. A paused view stops requesting continuous frames.

## Playback and device lifetime

The first frame establishes a time origin. Subsequent frames accumulate the difference between successive `GpuFrame::time()` values. The first frame after resume or device recreation establishes a new origin so elapsed time during a pause or detachment does not advance the clip. If the host stops sending frames while a view remains mounted, set `paused` before hiding it to exclude that interval.

A host that keeps the same `MeshView` can call `unmount()` to drop all device resources and `prepare()` to upload its current pose again. Calling `prepare()` repeatedly also replaces all old resources. Dropping the whole view releases the model too. Invalid geometry or sampling errors stop animation. The view exposes the message through `error()` and sends one NSH `error` event on the next drawable frame.


## Embed a TypeScript game with QuickJS

The optional `nsh` feature of `tide3d-js` provides [GameView](../packages/native-js/src/nsh.rs) for a trusted game bundle. It has no WebView dependency. See [the Apple host and comparison runner](../examples/nsh-city/README.md) for a complete example.

```rust
gpu_view()
    .renderer(|| GameView::new(include_str!("game.js")))
    .prop("input", move || controls.get())
    .prop("paused", move || paused.get().into())
    .on_native_event(move |event: &NativeEvent| {
        if event.name.as_ref() == "state" {
            status.set(event.data.clone());
        }
    })
    .flex_1()
```

If you bind `input`, define `globalThis.__tideViewInput = raw => { controls = JSON.parse(raw) }` before the first frame. Treat input as a latest-value snapshot. Include a monotonically increasing sequence for actions such as restart. Call `globalThis.__tideViewPost?.(JSON.stringify(state))` from a frame to publish the latest state. Only the last event for a draw reaches the UI. Enable `.profile_once()` for the first 100 CPU timing samples after 20 warm-up frames. Capture the `profile`, `startup` and `error` events on the host.

By default each worker owns its JS context and returns the command encoder to NSH. The render thread waits for the worker and NSH submits the frame. `.with_timeout(duration)` limits that wait to 10 seconds by default. Cancellation interrupts JS cooperatively and cannot cancel a blocking native function. Apply `paused` when hiding a view to freeze the game clock, even if a property change requests a redraw. Recreating the device or remounting the view starts a fresh session.

For a trusted bundle on a stable render thread, `GameView::new(source).on_render_thread()` lets QuickJS encode directly into NSH's borrowed frame. The runtime stays on the thread of its first draw. Moving the renderer to another thread without preparing it again fails explicitly. A normal drop releases the runtime on the surface thread. Dropping elsewhere revokes its handle and defers cleanup until the next local view draw or thread exit. The timeout is cooperative in this mode. A blocking native call can stall other surfaces. Keep the worker for workloads requiring a bounded wait.

Use `.profile_on_state()` instead of `.profile_once()` for sparse measurement events. Each state after warm-up receives a preceding `profile` event with the most recent 100 CPU sample pairs in microseconds, including the current frame. `cpuUs[i][0]` measures the JS step with its bindings and `cpuUs[i][1]` measures the full CPU encode including that step. Every tenth frame also requests a completion callback. `completionUs` omits pending samples and includes queueing, submission and callback scheduling. GPU execution time and display presentation require separate instrumentation. Both profiling modes are opt-in.

The rolling report also includes `meanMs` for the last 100 samples. `simulate` times the instrumented Rust flow updates. `extract` builds the view of bound instances. `streamUpload` includes CPU validation, retained mirrors and queue writes. `otherStep` is the remainder of the JS turn including other native bindings. `outsideStep` includes command encoding, message processing and any worker handoff after subtracting the turn. These are wall-time measurements. Frame counters `planarInstances`, `denseInstances`, `streamBytes` and `planarDispatches` describe the last sample in that window. Visibility dispatches are reported separately. The stream byte counter excludes configuration uniforms. For a full sample window, use `streamBytesPerFrame` for bound pose payloads and `viewBytesTotal` for the primary view uniform. `planarClassified` counts instances submitted through the specialized visibility classifier on the last sample. A Direct draw can still expand a delta packet while skipping visibility classification. See the [paired replay](alpha-2-parallel.zh-CN.md).

`profile.batches.parallel` counts batches that use the packed codec. Small batches are encoded on the calling thread. Use `r30` to replay the prior camera guard and three-way policy. A stable native view reuses its transform after revision checks. The host transfer counter includes typed array arguments. Scalar calls, device-local compute and physical bus traffic are separate from those bytes.

For a resident GPU simulation, use [the optional kernel trial](alpha-2-kernel.zh-CN.md). The window's `profile.kernel` counts dispatches, seed bytes, control bytes, report readbacks and the last submitted instance count. Report reads wait for GPU completion on the native host. Sampling excludes warm-up, so retain the startup and control-update costs separately. The fixed-point reference runs in WKWebView with the same input.

For a continuous Apple trial, `compare.mjs --cycles 2` records eight windows of 100 callbacks per mode. The mobile report checks simulator status, thermal state, low power mode, RSS, physical footprint and cumulative process CPU time. WebKit content and GPU processes are outside the app process. Callback intervals do not measure presentation. Device-only validation requires `mobile-report.mjs <file> --physical` and an installed development build on a connected iPhone.

`batches` counts submissions over that same window. `full`, `delta`, `motion` and `parallel` are mutually exclusive planar encoding choices. Each compact encoder can fall back to a full packet. `fused` counts batches that received rows from the simulation pass. `probing` counts batches during policy calibration. Compare the sum of `simulate` and `extract` when toggling fusion, since projection time moves into the simulation span. The CPU selector samples encoding and submission cost only. It does not wait for GPU completion.
