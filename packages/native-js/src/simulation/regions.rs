//! Own the simulation for the lifetime of one JS object. The renderer is
//! borrowed only during sync, so destroying a host cannot leave stale handles.
use super::{Ctx, Exception, Func, Object, Rc, RefCell, Renderer, TypedArray};
use rquickjs::Result;
use rquickjs::function::Flat;
use tide3d_three::network::RegionBatch;

pub(super) fn bind<'js>(simulation: &Object<'js>, host: Renderer) -> Result<()> {
    simulation.set(
        "createRegions",
        Func::from(
            move |ctx: Ctx<'js>,
                  config: TypedArray<'js, f64>,
                  nodes: TypedArray<'js, f64>,
                  edges: TypedArray<'js, f64>,
                  agents: TypedArray<'js, f64>,
                  origins: TypedArray<'js, f64>| {
                if [&config, &nodes, &edges, &agents, &origins]
                    .iter()
                    .any(|v| v.as_raw().is_none())
                {
                    return Err(Exception::throw_message(
                        &ctx,
                        "Detached regional network packet",
                    ));
                }
                let batch = RegionBatch::new(
                    config.as_ref(),
                    nodes.as_ref(),
                    edges.as_ref(),
                    agents.as_ref(),
                    origins.as_ref(),
                )
                .map_err(|e| Exception::throw_message(&ctx, e))?;
                region_object(ctx, batch, host.clone())
            },
        ),
    )
}
fn disposed(ctx: &Ctx<'_>) -> rquickjs::Error {
    Exception::throw_message(ctx, "Regional network disposed")
}

fn region_object<'js>(ctx: Ctx<'js>, batch: RegionBatch, host: Renderer) -> Result<Object<'js>> {
    let obj = Object::new(ctx)?;
    let world = Rc::new(RefCell::new(Some(batch)));
    let step = world.clone();
    obj.set(
        "advanceRegions",
        Func::from(
            move |ctx: Ctx<'js>, count: f64, closed: f64, x0: f64, z0: f64, x1: f64, z1: f64| {
                let data = crate::phases::simulation(|| {
                    step.borrow_mut()
                        .as_mut()
                        .ok_or("Regional network disposed")?
                        .update(count, closed, [x0, z0, x1, z1])
                })
                .map_err(|e| Exception::throw_message(&ctx, e))?;
                TypedArray::new(ctx, data)
            },
        ),
    )?;
    let step = world.clone();
    obj.set(
        "advanceRegionsIn",
        Func::from(
            move |ctx: Ctx<'js>,
                  count: f64,
                  region: f64,
                  closed: f64,
                  Flat((x0, z0, x1, z1)): Flat<(f64, f64, f64, f64)>| {
                let data = crate::phases::simulation(|| {
                    step.borrow_mut()
                        .as_mut()
                        .ok_or("Regional network disposed")?
                        .update_in(count, region, closed, [x0, z0, x1, z1])
                })
                .map_err(|e| Exception::throw_message(&ctx, e))?;
                TypedArray::new(ctx, data)
            },
        ),
    )?;
    let inspect = world.clone();
    obj.set(
        "observe",
        Func::from(move |ctx: Ctx<'js>| {
            let data = inspect
                .borrow()
                .as_ref()
                .ok_or_else(|| disposed(&ctx))?
                .snapshot();
            TypedArray::new(ctx, data)
        }),
    )?;
    let matrices = world.clone();
    obj.set(
        "transforms",
        Func::from(move |ctx: Ctx<'js>| {
            let data = matrices
                .borrow()
                .as_ref()
                .ok_or_else(|| disposed(&ctx))?
                .matrices();
            TypedArray::new(ctx, data)
        }),
    )?;
    for (name, query) in [
        ("workers", RegionBatch::workers as fn(&RegionBatch) -> usize),
        ("exportWorkers", RegionBatch::export_workers),
        ("workerLimit", RegionBatch::worker_limit),
    ] {
        let source = world.clone();
        obj.set(
            name,
            Func::from(move |ctx: Ctx<'js>| {
                let source = source.borrow();
                let world = source.as_ref().ok_or_else(|| disposed(&ctx))?;
                Ok::<_, rquickjs::Error>(query(world))
            }),
        )?;
    }
    super::attach_source(&obj, "syncRegions", world, host)?;
    Ok(obj)
}

#[test]
fn regional_network_summary_and_disposal_in_quickjs() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        super::bind(&ctx.globals()).unwrap();
        let passed = ctx
            .eval::<bool, _>(
                r#"
            const from = a=>new Float64Array(a);
            const sim = createSimulation();
            const create = ()=>sim.createRegions(
              from([1,4,0]), from([0,0,20,0,40,0]), from([0,1,1,2]),
              from([0,1,10,12,2]), from([0,0,1,100,50,0.5])
            );
            const network = create(), other = create();
            const summary = network.advanceRegions(2,-1,100,0,120,60);
            const detail = network.observe(), transforms = network.transforms();
            let missing=false, disposed=false;
            try { network.syncRegions(1,0,new Float32Array(16)) } catch(e){
                missing = /Missing instance renderer/.test(e.message);
            }
            network.free();
            network.free();
            try { network.observe() } catch(e){ disposed=/disposed/.test(e.message) }
            const prior = other.observe()[0];
            const named = other.advanceRegionsIn(100,1,1,100,0,120,60);
            missing && disposed && other.workers()===1 && prior===0 &&
              named[3]===1 && other.observe()[8]===116 &&
              summary instanceof Float64Array && summary.byteLength===72 &&
              summary[0]===2 && summary[7]===1 && summary[8]===2 &&
              detail.length===18 && detail[7]===1 &&
              transforms.length===16 && transforms[12]===Math.fround(detail[8])
        "#,
            )
            .unwrap();
        assert!(passed);
    });
}
