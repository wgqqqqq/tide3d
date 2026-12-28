//! cargo run --locked --example asset_check
//! Exercise real GLB decoding and hot reload without a GPU or network.
use serde_json::json;
use std::{
    fs,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant, SystemTime},
};
use tide3d_assets::{AssetCache, DecodeQueue, FileLoader};
use tide3d_gltf::Model;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const REEF: &[u8] = include_bytes!("data/reef.glb");

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Result<Self> {
        let id = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)?
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("tide3d-reef-{}-{id}", std::process::id()));
        fs::create_dir(&dir)?;
        Ok(Self(dir.join("reef.glb")))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
        let _ = fs::remove_dir(self.0.parent().unwrap());
    }
}

// Rebuild only the fixture's JSON chunk, keeping all binary data intact.
fn tinted_reef() -> Result<Vec<u8>> {
    let end = 20 + u32::from_le_bytes(REEF[12..16].try_into()?) as usize;
    let mut doc: serde_json::Value = serde_json::from_slice(&REEF[20..end])?;
    doc["materials"][0]["pbrMetallicRoughness"]["baseColorFactor"][0] = json!(0.25);
    let mut chunk = serde_json::to_vec(&doc)?;
    chunk.resize(chunk.len().next_multiple_of(4), b' ');
    let mut bytes = REEF[..20].to_owned();
    bytes[12..16].copy_from_slice(&u32::try_from(chunk.len())?.to_le_bytes());
    bytes.extend(chunk);
    bytes.extend_from_slice(&REEF[end..]);
    let length = u32::try_from(bytes.len())?;
    bytes[8..12].copy_from_slice(&length.to_le_bytes());
    Ok(bytes)
}

fn wait(files: &mut FileLoader<Model>, done: impl Fn() -> bool) -> Result<()> {
    let start = Instant::now();
    loop {
        files.poll(|_, bytes| Model::from_glb(&bytes));
        if done() {
            return Ok(());
        }
        if start.elapsed() > Duration::from_secs(15) {
            return Err(format!("asset timeout, {:?}", files.stats()).into());
        }
        std::thread::sleep(Duration::from_millis(2));
    }
}

// Decode two independent GLBs on one worker. The host accepts at most one
// result per tick. The second reader of Reef shares the original request.
fn background_decode() -> Result<serde_json::Value> {
    let cache = AssetCache::new();
    let host = std::thread::current().id();
    let mut jobs = DecodeQueue::new(2, move |bytes: Vec<u8>| {
        assert_ne!(std::thread::current().id(), host);
        Model::from_glb(&bytes)
    })?;
    let (reef, first) = cache.request("reef");
    let (same, duplicate) = cache.request("reef");
    let (tinted, second) = cache.request("tinted");
    assert!(duplicate.is_none());
    jobs.submit(first.unwrap(), REEF.to_vec()).unwrap();
    jobs.submit(second.unwrap(), tinted_reef()?).unwrap();
    assert!(reef.loading() && tinted.loading());
    let start = Instant::now();
    let mut published = 0;
    while jobs.in_flight() > 0 {
        let count = jobs.poll(1);
        assert!(count <= 1);
        published += count;
        if published == 1 {
            assert!(reef.get().is_some() && tinted.loading());
        }
        if start.elapsed() > Duration::from_secs(15) {
            return Err("background GLB decode timed out".into());
        }
        if count == 0 {
            std::thread::sleep(Duration::from_millis(2));
        }
    }
    assert_eq!(published, 2);
    assert!(Arc::ptr_eq(&reef.get().unwrap(), &same.get().unwrap()));
    assert_eq!(
        tinted.get().unwrap().meshes()[0].material.base_color[0],
        0.25
    );
    Ok(json!({"published":published,"maxPerPoll":1,"cacheHits":cache.stats().hits}))
}

fn main() -> Result<()> {
    let scratch = Scratch::new()?;
    let path = &scratch.0;
    fs::write(path, REEF)?;
    let mut files = FileLoader::with_interval(Duration::from_millis(25));
    let first = files.watch(path);
    let second = files.watch(path);
    assert_eq!(files.stats().loads, 1);
    wait(&mut files, || !first.loading())?;
    let original = first
        .get()
        .ok_or_else(|| first.error().unwrap_or_default())?;
    assert!(Arc::ptr_eq(&original, &second.get().unwrap()));

    fs::write(path, b"broken GLB")?;
    wait(&mut files, || first.error().is_some())?;
    assert_eq!(second.version(), 1);
    assert!(Arc::ptr_eq(&original, &second.get().unwrap()));

    fs::write(path, tinted_reef()?)?;
    wait(&mut files, || second.version() == 2)?;
    assert!(first.error().is_none());
    let (version, current) = first.snapshot().unwrap();
    assert!(Arc::ptr_eq(&current, &second.get().unwrap()));
    assert_eq!(original.meshes()[0].material.base_color[0], 1.0);
    assert_eq!(current.meshes()[0].material.base_color[0], 0.25);
    let weak = Arc::downgrade(&current);
    drop((original, current, first, second));
    let collected = files.collect();
    let stats = files.stats();
    assert_eq!(collected, 1);
    assert!(weak.upgrade().is_none());
    assert_eq!(
        (stats.entries, stats.hits, stats.failures, stats.published),
        (0, 1, 1, 2)
    );
    println!(
        "{}",
        json!({
            "version": version,
            "loads": stats.loads,
            "published": stats.published,
            "cacheHits": stats.hits,
            "rejected": stats.failures,
            "collected": collected,
            "live": stats.entries,
            "backgroundDecode": background_decode()?
        })
    );
    Ok(())
}
