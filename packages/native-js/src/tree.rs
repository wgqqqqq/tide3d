//! One scanner per scene root. JS owns topology and ordinary local transforms.
//! Bound transforms come from their Rust behavior graph before world propagation.
#[path = "tree/extraction.rs"]
mod extraction;
#[path = "tree/frame.rs"]
mod frame;
#[path = "tree/instances.rs"]
mod instances;
#[path = "tree/materials.rs"]
mod materials;
#[path = "tree/render.rs"]
mod render;
#[path = "tree/resident.rs"]
mod resident;
#[path = "tree/scan.rs"]
mod scan;
use crate::bridge_profile::Tree as Func;
use rquickjs::{Ctx, Exception, Function, Object, TypedArray, Value};
use std::cell::RefCell;
use tide3d::transform_tree::{Transform, TransformTree};

type HostRef = std::rc::Weak<RefCell<crate::Host>>;

#[cfg(test)]
pub(crate) fn bind(api: &Object<'_>) -> rquickjs::Result<()> {
    bind_host(api, HostRef::default())
}

pub(crate) fn bind_host(api: &Object<'_>, host: HostRef) -> rquickjs::Result<()> {
    api.set(
        "materialPreflight",
        crate::bridge_profile::Preflight::from(materials::preflight),
    )?;
    api.set(
        "createTransformTree",
        Func::from(move |ctx| create(ctx, host.clone())),
    )
}

fn create<'js>(ctx: Ctx<'js>, host: HostRef) -> rquickjs::Result<Object<'js>> {
    let api = Object::new(ctx)?;
    let state = std::rc::Rc::new(RefCell::new(render::State::default()));
    extraction::bind(&api, state.clone())?;
    let delta = state.clone();
    api.set(
        "delta",
        Func::from(
            move |nodes: rquickjs::Array<'js>,
                  dirty: rquickjs::Array<'js>,
                  exposed: rquickjs::Array<'js>| {
                let mut state = delta
                    .try_borrow_mut()
                    .map_err(|_| Exception::throw_message(nodes.ctx(), "Reentrant matrix delta"))?;
                let state = &mut *state;
                let result = state.scanner.delta(nodes, dirty, exposed);
                // Failed array writes and late fallbacks may follow a tree commit.
                state.world.publish(state.scanner.world());
                result
            },
        ),
    )?;
    let scanner = state.clone();
    api.set(
        "scan",
        Func::from(
            move |scene: Object<'js>,
                  ordinary: Value<'js>,
                  compose: Value<'js>,
                  validate: Function<'js>,
                  skin: rquickjs::function::Opt<Value<'js>>,
                  retain: rquickjs::function::Opt<bool>| {
                let mut scan = scanner
                    .try_borrow_mut()
                    .map_err(|_| Exception::throw_message(scene.ctx(), "Reentrant matrix scan"))?;
                let state = &mut *scan;
                state.scene = None;
                let result = state.scanner.scan(
                    scene,
                    ordinary,
                    compose,
                    validate,
                    skin.0,
                    retain.0.unwrap_or(false),
                );
                // Like delta, a public setter can throw or replace another
                // matrix with unsupported storage after the tree commits.
                // Publish on both failures. A rejection before commit can
                // only invalidate the previous changed slots again.
                state.world.publish(state.scanner.world());
                result
            },
        ),
    )?;
    if host.strong_count() != 0 {
        frame::bind(&api, state.clone())?;
        resident::bind(&api, state.clone(), host.clone())?;
        instances::bind(&api, state.clone(), host)?;
    }
    api.set(
        "cull",
        Func::from(
            move |planes: TypedArray<'js, f64>,
                  count: u32,
                  edits: TypedArray<'js, f64>,
                  view: rquickjs::function::Opt<u32>| {
                let mut state = state.try_borrow_mut().map_err(|_| {
                    Exception::throw_message(planes.ctx(), "Reentrant render world update")
                })?;
                state.cull(planes, count, edits, view.0.unwrap_or(0))
            },
        ),
    )?;
    let tree = RefCell::new(TransformTree::default());
    api.set(
        "update",
        Func::from(move |count: u32, input: TypedArray<'js, f64>| {
            let ctx = input.ctx().clone();
            let fail = |reason: &str| Exception::throw_message(&ctx, reason);
            if input.as_raw().is_none() {
                return Err(fail("Detached tree input"));
            }
            let data: &[f64] = input.as_ref();
            let (rows, tail) = data.as_chunks::<12>();
            if !tail.is_empty() || rows.len() > count as usize {
                return Err(fail("Invalid tree packet"));
            }
            let mut changes = Vec::with_capacity(rows.len());
            for &[slot, p, x, y, z, qx, qy, qz, qw, sx, sy, sz] in rows {
                if slot != slot as u32 as f64 || (p != -1. && p != p as u32 as f64) {
                    return Err(fail("Invalid tree slot"));
                }
                changes.push((
                    slot as usize,
                    Transform {
                        parent: (p != -1.).then_some(p as usize),
                        translation: [x, y, z],
                        quaternion: [qx, qy, qz, qw],
                        scale: [sx, sy, sz],
                    },
                ));
            }
            let mut state = tree.borrow_mut();
            state.update(count as usize, &changes).map_err(fail)?;
            let mut result = Vec::with_capacity(state.changed().len() * 33);
            for &slot in state.changed() {
                result.push(slot as f64);
                result.extend_from_slice(state.local(slot).unwrap());
                result.extend_from_slice(state.world(slot).unwrap());
            }
            TypedArray::new(ctx, result)
        }),
    )?;
    Ok(api)
}

#[test]
fn quickjs_sparse_updates() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        assert!(
            ctx.eval::<bool, _>(
                r#"
            const tree=createTransformTree();
            const row=(i,p,x)=>[i,p,x,0,0,0,0,0,1,1,1,1];
            const a=tree.update(2,new Float64Array([...row(0,-1,2),...row(1,0,4)]));
            const b=tree.update(2,new Float64Array());
            const c=tree.update(2,new Float64Array(row(0,-1,5)));
            let caught=false;
            try { tree.update(2,new Float64Array(row(0,1,2))); } catch { caught=true; }
            a.length===66 && a[62]===6 && !b.length && c[62]===9 && caught
        "#
            )
            .unwrap()
        );
    });
}

#[test]
fn quickjs_scan() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        assert!(
            ctx.eval::<bool, _>(
                r#"
            const tree = createTransformTree();
            const ordinary = () => {}, compose = () => {};
            function node(parent, x) {
              const obj = {
                updateMatrixWorld: ordinary, updateMatrix: compose,
                matrixAutoUpdate: true, matrixWorldAutoUpdate: true,
                children: [], parent, pivot: null,
                position: {x, y:0, z:0}, scale: {x:1, y:1, z:1},
                quaternion: {_x:0, _y:0, _z:0, _w:1},
                matrix: {elements: []}, matrixWorld: {elements: []},
              };
              if (parent) parent.children.push(obj);
              return obj;
            }
            const root = node(null, 2), leaf = node(root, 4);
            const world = leaf.matrixWorld.elements;
            const sync = () => tree.scan(root, ordinary, compose,
                deferred => deferred.every(obj => obj.updateMatrixWorld === ordinary));
            const init = sync(), idle = sync();
            world[12] = 90;
            leaf.matrix.elements[0] = -1;
            const repair = sync();
            const ok = world[12] === 6 && leaf.matrix.elements[0] === 1;
            root.position.x = 5;
            const sub = node(leaf, 0);
            sub.updateMatrixWorld = () => {};
            const untouched = !sync() && world[12] === 6;
            sub.updateMatrixWorld = ordinary;
            sub.matrixAutoUpdate = false;
            const moved = sync();
            init.nodes === 2 && !idle.writes && !idle.updates && repair.writes === 2 &&
              !repair.updates && ok && untouched && moved.updates === 2 &&
              moved.branches[0] === sub && world === leaf.matrixWorld.elements &&
              world[12] === 9 && leaf.matrixWorldNeedsUpdate === false
        "#
            )
            .unwrap()
        );
    });
}

#[test]
#[ignore = "requires tools/three/native npm dependencies and a three.core.js build"]
fn tree_sdk() {
    let output = std::process::Command::new("node")
        .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
        .arg("tools/three/native/tree-probe.mjs")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let runtime = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&runtime).unwrap();
    let result: serde_json::Value = context.with(|ctx| {
        let api = Object::new(ctx.clone()).unwrap();
        bind(&api).unwrap();
        crate::simulation::bind_renderer(&api, HostRef::default()).unwrap();
        let start = std::time::Instant::now();
        api.set(
            "clock",
            Func::from(move || start.elapsed().as_secs_f64() * 1000.),
        )
        .unwrap();
        ctx.globals().set("__native", api).unwrap();
        ctx.eval::<(), _>(output.stdout).unwrap();
        let json = ctx
            .eval::<String, _>("JSON.stringify(__tideReplayProbe)")
            .unwrap();
        serde_json::from_str(&json).unwrap()
    });
    println!("{result}");
    assert_eq!(result["same"], true);
    assert_eq!(result["cases"][0]["stats"]["matrixNativeScan"], false);
    assert_eq!(result["cases"][1]["stats"]["matrixNativeScan"], true);
    assert_eq!(result["cases"][1]["stats"]["matrixUpdates"], 148);
    for case in [1, 2] {
        let stats = &result["cases"][case]["stats"];
        assert_eq!(stats["matrixBytes"], 0);
        assert_eq!(stats["matrixWrites"], 592);
        assert_eq!(stats["matrixFallbacks"], 364);
    }
}

#[test]
fn render_world_recovers_from_throwing_matrix_write() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        assert!(
            ctx.eval::<bool, _>(
                r#"
            const tree = createTransformTree(), ordinary = () => {}, compose = () => {};
            const root = {
                id: 1, parent: null, pivot: null, children: [],
                updateMatrixWorld: ordinary, updateMatrix: compose,
                matrixAutoUpdate: true, matrixWorldAutoUpdate: true,
                position: {x:0,y:0,z:0}, scale: {x:1,y:1,z:1},
                quaternion: {_x:0,_y:0,_z:0,_w:1},
                matrix: {elements: []}, matrixWorld: {elements: []},
            };
            const sync = () => tree.scan(root, ordinary, compose, () => true);
            const planes = new Float64Array(24);
            planes.set([-1,0,0,1]);
            const cull = rows => tree.cull(planes, 1, new Float64Array(rows)).mask[0];
            sync();
            const initial = cull([0,1,0,0,0,0.5,0]);
            const elements = root.matrixWorld.elements;
            Object.defineProperty(elements, 12, {
                configurable: true, get(){return 0}, set(){throw Error('write')}
            });
            root.position.x = 3;
            let caught = false;
            try { sync() } catch(e) { caught = e.message === 'write' }
            delete elements[12];
            sync();
            caught && elements[12] === 3 && initial === 1 && cull([]) === 2
            "#,
            )
            .unwrap()
        );
    });
}
