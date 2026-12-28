# Loading and replacing resources

[tide3d-assets](../crates/tide3d-assets/src/lib.rs) is a standard-library-only cache. A key identifies one shared resource. A handle follows successful replacements and a snapshot keeps one revision alive. The caller decides which bytes, decoded objects or prepared resources are safe to publish.

## Try a replacement

Run the checks from the repository root. The [asset example](../examples/asset_check.rs) needs no display, GPU or network connection.

```sh
cargo test --locked -p tide3d-assets
cargo run --locked --example asset_check
```

The example copies Reef into a temporary directory, watches the file twice, tries a corrupt update, then changes a material in the GLB. Both readers see versions 1, 1 and 2. It also checks that the first snapshot keeps its original color and that dropping the readers frees the new model. The output reports cache hits, rejected attempts, publications and remaining live resources. A second check decodes the original and tinted GLBs on a background thread and publishes at most one per poll. Look for `backgroundDecode` in its JSON output.

## Native files

Run `cargo run --locked --example island -- --watch-reef examples/data/reef.glb` to watch a local GLB. Pass a working copy of your own to try edits. The desktop host shows embedded Reef until the first successful replacement.

Keep the loader and handles across frames. Poll once per frame or on a timer, including when the scene is idle.

```rust
use tide3d_assets::FileLoader;
use tide3d_gltf::Model;

let mut files = FileLoader::new();
let reef = files.watch("examples/data/reef.glb");

// In the host update callback
files.poll(|_, bytes| Model::from_glb(&bytes));
if let Some((version, model)) = reef.snapshot() {
    // Use model.meshes() when the version changes.
}
if let Some(error) = reef.error() {
    // Report the failed attempt. A previous model can still be available.
}
```

- One worker per loader handles metadata and file reads. The completed-result channel holds one update while the host is idle. The worker can also hold one pending result. The loader accepts regular files up to 128 MiB.
- Paths use Rust path equality. Use consistent absolute paths when aliases or changes to the working directory are possible. A second watch joins a pending read or shares its result.
- The worker checks modification time and byte length. The default interval is 250 ms. Set it with `FileLoader::with_interval`. Use `files.reload(path)` to force a read if a tool preserves both fields. A missing file is checked again while a handle remains alive.
- `poll` processes available results, runs the decoder on the calling thread and returns the number of successful publications. A costly decoder can stall that frame. To move CPU decoding to another thread, pass the bytes and a separate cache ticket to a background queue.
- For independent animation clocks, cache validated bytes and create a mutable [model](assets.md) per instance. An `Arc<Model>` provides shared read access. Stage renderer changes separately so a failed upload leaves the previous frame usable.

## Native background decoding

Use [DecodeQueue](../crates/tide3d-assets/src/decode.rs) with a cache of decoded objects. The queue runs one decoder on a native thread. The host controls publication by calling `poll` each frame. Keep one queue and the handles across frames.

```rust
use std::sync::mpsc::TrySendError;
use tide3d_assets::{AssetCache, DecodeQueue};
use tide3d_gltf::Model;

let cache = AssetCache::new();
let mut jobs = DecodeQueue::new(2, |bytes: Vec<u8>| Model::from_glb(&bytes))?;
let (model, ticket) = cache.request("reef.glb");
let mut pending = ticket.map(|ticket| (ticket, glb_bytes));

// In the host update callback
let published = jobs.poll(1);
if let Some((ticket, bytes)) = pending.take() {
    match jobs.submit(ticket, bytes) {
        Ok(()) => {}
        Err(TrySendError::Full(job)) => pending = Some(job),
        Err(TrySendError::Disconnected((ticket, _))) => {
            ticket.complete(Err("decoder stopped".into()));
        }
    }
}
if let Some((version, snapshot)) = model.snapshot() {
    // Stage changed resources on the GPU when the version advances.
}
```

A capacity of two allows at most two jobs across queued inputs, the active decoder and unpolled results. This counts objects, so budget the size of each input separately. `submit` never waits for a free slot. Both error variants return the original ticket and input. A full queue can accept a retry after the host drains a result. If the worker disconnected after a panic, create a fresh queue.

`poll(1)` checks at most one result and returns the number of successful publications. A failed or superseded result consumes a slot in that frame's budget and leaves the last good revision intact. Obsolete requests are checked before decoding and again before publication. `in_flight()` counts accepted jobs waiting for the host to drain their results. Dropping the queue allows a running decode to finish and cancels unpublished requests. The queue controls CPU work and publication. GPU uploads remain the host's responsibility.

### Staged desktop model updates

[The desktop Reef host](../examples/island.rs) uses `FileLoader::poll_reads` to hand changed bytes and their cache tickets to a bounded `DecodeQueue::staged`. File reads and `Model::from_glb` run on separate workers. While both decode slots are full, the host retains only the latest waiting edit of the watched file.

On each host poll, file completions are processed first. This lets newer edits and read failures invalidate earlier decode tickets. Then `jobs.poll_with(1, prepare)` handles at most one completed result. The host builds GPU resources from a current model in `prepare`. Only a successful publication advances the watched version and replaces the live object. The accepted model stays available during a failed replacement, a pause, a surface rebuild or suspension. Rebuilding the GPU view reuses the decoded model.

The queue runs on native targets. Wasm hosts can provide decoded data from browser APIs through the same cache.

## Browser and other hosts

Open `/reef.html?watch` on a server that sends an ETag for `reef.glb`. The visible page checks for changes once per second. It retains the last accepted version and remembers a rejected ETag to avoid repeatedly decoding a broken file. Restoring the original file clears the error without a new publication. If the initial response lacks an ETag the page disables automatic updates.

On wasm32, the crate omits the file worker. A host can supply data from a fetch, an application bundle or a native asset manager through the same cache. A request can cross an await point without keeping the entry alive.

```rust
use tide3d_assets::{AssetCache, Request};
use tide3d_gltf::Model;

fn finish(ticket: Request<Model>, response: Result<Vec<u8>, String>) {
    if ticket.is_current() {
        let decoded = response.and_then(|bytes| Model::from_glb(&bytes));
        ticket.complete(decoded);
    }
}

let cache = AssetCache::<Model>::new();
let (reef, ticket) = cache.request("reef.glb");
// Only Some(ticket) starts a fetch. Call finish(ticket, result) on completion.
// Keep reef in the scene and read reef.snapshot() when drawing.
```

A pending or successful entry produces no additional ticket. After a failed first load, `request` can retry. Use `reload` for an explicit replacement, including when the previous attempt is still in progress. Each ticket can complete once. Dropping an unfinished current ticket cancels the attempt. A superseded ticket cannot change the new state, even if its original key was collected and reused.

`complete` returns whether the cache accepted the result. An accepted error leaves the version and value intact. Success increments the version and clears the diagnostic. Check `snapshot()` to obtain the version and shared value atomically. Share a cache between native workers via `Arc` when the key and asset types support it.

## Lifetime and observability

Dropping the last handle releases the cache's strong reference immediately. Existing snapshots retain their objects until dropped. Call `collect()` to remove unused key metadata. File polling also collects unused watches. Removing a watch discards any late response while an OS read already in progress may finish.

`stats()` reports live entries and the counts of ready and pending entries. These last two counts can overlap during a reload. The cumulative counters cover hits, issued tickets, publications, failures, stale tickets and cancellations. An unchanged filesystem probe issues no ticket. Concurrent completions can change counters during sampling.

## Browser smoke check

After [building and serving the web example](../tools/web-parity.md), point the [watch check](../tools/watch-smoke.mjs) at its local URL. It uses the same Playwright and Chrome environment variables as the [Reef check](../tools/reef-smoke.mjs).

```sh
node tools/watch-smoke.mjs http://127.0.0.1:8042/
```

Playwright intercepts Reef requests in that page. A conditional GET receives a 304, a corrupt GLB is rejected with version 1 still active, restoring the previous bytes or recovering from a 503 clears the error, and a new valid response publishes version 2. The script prints the observed requests and canvas states as JSON.
