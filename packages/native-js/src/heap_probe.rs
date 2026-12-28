//! Compare retained QuickJS allocations, separately from Rust and GPU memory.
use rquickjs::{CatchResultExt, Context, Object, Runtime};
use serde_json::{Value, json};

fn measure(mode: &str) -> Value {
    let output = std::process::Command::new("node")
        .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
        .args(["tools/three/native/heap-probe.mjs", mode])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let runtime = Runtime::new().unwrap();
    let context = Context::full(&runtime).unwrap();
    context.with(|ctx| {
        let api = Object::new(ctx.clone()).unwrap();
        crate::tree::bind(&api).unwrap();
        ctx.globals().set("__native", api).unwrap();
        ctx.eval::<(), _>(output.stdout).catch(&ctx).unwrap();
    });
    runtime.run_gc();
    let initial = runtime.memory_usage();
    let mut report = json!({});
    for stage in ["create", "bind", "edit", "read", "release"] {
        let start = std::time::Instant::now();
        context.with(|ctx| {
            assert!(
                ctx.eval::<bool, _>(format!("heapProbe.{stage}()"))
                    .catch(&ctx)
                    .unwrap(),
                "{mode} {stage}"
            );
        });
        let ms = start.elapsed().as_secs_f64() * 1000.;
        runtime.run_gc();
        let mem = runtime.memory_usage();
        report[stage] = json!({
            "ms":ms, "bytes":mem.memory_used_size - initial.memory_used_size,
            "shapeBytes":mem.shape_size - initial.shape_size,
            "objects":mem.obj_count - initial.obj_count,
        });
    }
    report
}

#[test]
#[ignore = "requires tools/three/native npm dependencies and a three.core.js build"]
fn retained_scene() {
    let mut results = json!({});
    for mode in ["reference", "shared", "deferred"] {
        results[mode] = measure(mode);
    }
    println!("tree-heap {results}");
    let bytes = |mode: &str, stage: &str| results[mode][stage]["bytes"].as_i64().unwrap();
    assert!(bytes("shared", "bind") < bytes("reference", "bind"));
    assert!(bytes("deferred", "bind") < bytes("shared", "bind"));
    // A detached transform reference must not retain the old graph.
    assert!(bytes("deferred", "release") < bytes("deferred", "bind") / 10);
}
