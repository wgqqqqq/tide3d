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
