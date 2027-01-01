//! QuickJS host adapter. Each JS game owns its own Rust world, even without a GPU.
use crate::bridge_profile::Simulation as Func;
use rquickjs::{Ctx, Exception, Object, TypedArray};
use std::{cell::RefCell, rc::Rc};
use tide3d::{scene_state::SceneState, simulation::Simulation};

mod behavior;
mod delivery;
mod particles;
mod partition;
mod regions;
type Renderer = std::rc::Weak<RefCell<super::Host>>;

#[cfg(test)]
fn bind(api: &Object<'_>) -> rquickjs::Result<()> {
    bind_renderer(api, Renderer::default())
}
pub(super) fn bind_renderer<'js>(api: &Object<'js>, host: Renderer) -> rquickjs::Result<()> {
    api.set("stepParticles", Func::from(particles::step))?;
    api.set(
        "createSimulation",
        Func::from(move |ctx: Ctx<'js>| create(ctx, host.clone())),
    )
}

fn create<'js>(ctx: Ctx<'js>, host: Renderer) -> rquickjs::Result<Object<'js>> {
    let instance = Object::new(ctx)?;
    instance.set("createBehaviorGraph", Func::from(behavior::create))?;
    instance.set("createPartition", Func::from(partition::create))?;
    instance.set("createDelivery", Func::from(delivery::create))?;
    instance.set("createTrade", Func::from(trade))?;
    instance.set("createLogistics", Func::from(logistics))?;
    instance.set("createSettlement", Func::from(settlement))?;
    let renderer = host.clone();
    instance.set(
        "createNetwork",
        Func::from(
            move |ctx: Ctx<'js>,
                  config: TypedArray<'js, f64>,
                  nodes: TypedArray<'js, f64>,
                  edges: TypedArray<'js, f64>,
                  agents: TypedArray<'js, f64>| {
                network(ctx, config, nodes, edges, agents, renderer.clone())
            },
        ),
    )?;
    regions::bind(&instance, host.clone())?;
    instance.set(
        "createFlow",
        Func::from(
            move |ctx: Ctx<'js>, options: TypedArray<'js, f64>, agents: TypedArray<'js, f64>| {
                flow(ctx, options, agents, host.clone())
            },
        ),
    )?;
    instance.set("createTraffic", Func::from(traffic))?;
    instance.set(
        "compileScatter",
        Func::from(move |rows: TypedArray<'js, f64>| {
            let ctx = rows.ctx().clone();
            if rows.as_raw().is_none() {
                return Err(Exception::throw_message(&ctx, "Detached scatter input"));
            }
            let output = tide3d::geometry::compile_scatter(rows.as_ref())
                .map_err(|e| Exception::throw_message(&ctx, e))?;
            TypedArray::new(ctx, output)
        }),
    )?;
    instance.set(
        "createProxy",
        Func::from(move |rows: TypedArray<'js, f32>, size: f32| {
            let ctx = rows.ctx().clone();
            if rows.as_raw().is_none() {
                return Err(Exception::throw_message(&ctx, "Detached static cluster"));
            }
            let mesh = tide3d::geometry::cluster_proxy(rows.as_ref(), size)
                .map_err(|e| Exception::throw_message(&ctx, e))?;
            TypedArray::new(ctx, mesh)
        }),
    )?;
    instance.set(
        "bakeForgeMaterial",
        Func::from(
            move |preset: u32, resolution: u32, seed: u32, params: TypedArray<'js, f32>| {
                let ctx = params.ctx().clone();
                if params.as_raw().is_none() {
                    return Err(Exception::throw_message(
                        &ctx,
                        "Detached forge material params",
                    ));
                }
                let packet =
                    tide3d::forge::bake_material_packet(preset, resolution, seed, params.as_ref())
                        .map_err(|e| Exception::throw_message(&ctx, e))?;
                TypedArray::new(ctx, packet)
            },
        ),
    )?;
    instance.set(
        "forgeCsgBoolean",
        Func::from(
            move |op: u32,
                  pos_a: TypedArray<'js, f32>,
                  idx_a: TypedArray<'js, u32>,
                  pos_b: TypedArray<'js, f32>,
                  idx_b: TypedArray<'js, u32>| {
                let ctx = pos_a.ctx().clone();
                if pos_a.as_raw().is_none()
                    || idx_a.as_raw().is_none()
                    || pos_b.as_raw().is_none()
                    || idx_b.as_raw().is_none()
                {
                    return Err(Exception::throw_message(&ctx, "Detached CSG mesh buffer"));
                }
                let mesh = tide3d::forge_mesh::csg_boolean(
                    op,
                    pos_a.as_ref(),
                    idx_a.as_ref(),
                    pos_b.as_ref(),
                    idx_b.as_ref(),
                )
                .map_err(|e| Exception::throw_message(&ctx, e))?;
                TypedArray::new(ctx, mesh.to_packet())
            },
        ),
    )?;
    instance.set(
        "forgeQemSimplify",
        Func::from(
            move |positions: TypedArray<'js, f32>,
                  uvs: TypedArray<'js, f32>,
                  indices: TypedArray<'js, u32>,
                  target_triangles: u32| {
                let ctx = positions.ctx().clone();
                if positions.as_raw().is_none()
                    || uvs.as_raw().is_none()
                    || indices.as_raw().is_none()
                {
                    return Err(Exception::throw_message(&ctx, "Detached QEM mesh buffer"));
                }
                let mesh = tide3d::forge_mesh::qem_simplify(
                    positions.as_ref(),
                    uvs.as_ref(),
                    indices.as_ref(),
                    target_triangles as usize,
                )
                .map_err(|e| Exception::throw_message(&ctx, e))?;
                TypedArray::new(ctx, mesh.to_packet())
            },
        ),
    )?;
    instance.set(
        "forgeCompressBc7",
        Func::from(move |rgba: TypedArray<'js, u8>, resolution: u32| {
            let ctx = rgba.ctx().clone();
            if rgba.as_raw().is_none() {
                return Err(Exception::throw_message(&ctx, "Detached BC7 input buffer"));
            }
            let out = tide3d::forge::compress_material_packet_bc7(rgba.as_ref(), resolution)
                .map_err(|e| Exception::throw_message(&ctx, e))?;
            TypedArray::new(ctx, out)
        }),
    )?;
    instance.set(
        "forgeDecompressBc7",
        Func::from(move |bc7: TypedArray<'js, u8>, resolution: u32| {
            let ctx = bc7.ctx().clone();
            if bc7.as_raw().is_none() {
                return Err(Exception::throw_message(&ctx, "Detached BC7 input buffer"));
            }
            let out = tide3d::forge::decompress_material_packet_bc7(bc7.as_ref(), resolution)
                .map_err(|e| Exception::throw_message(&ctx, e))?;
            TypedArray::new(ctx, out)
        }),
    )?;
    instance.set(
        "forgeEncodeKtx2Bc7",
        Func::from(
            move |rgba: TypedArray<'js, u8>, width: u32, height: u32, srgb: bool| {
                let ctx = rgba.ctx().clone();
                if rgba.as_raw().is_none() {
                    return Err(Exception::throw_message(&ctx, "Detached KTX2 input buffer"));
                }
                let out = tide3d::forge_ktx2::encode_ktx2_bc7(rgba.as_ref(), width, height, srgb)
                    .map_err(|e| Exception::throw_message(&ctx, e))?;
                TypedArray::new(ctx, out)
            },
        ),
    )?;
    instance.set(
        "forgeDecodeKtx2Bc7",
        Func::from(move |ktx2: TypedArray<'js, u8>| {
            let ctx = ktx2.ctx().clone();
            if ktx2.as_raw().is_none() {
                return Err(Exception::throw_message(&ctx, "Detached KTX2 input buffer"));
            }
            let out = tide3d::forge_ktx2::decode_ktx2_bc7(ktx2.as_ref())
                .map_err(|e| Exception::throw_message(&ctx, e))?;
            TypedArray::new(ctx, out.rgba)
        }),
    )?;
    instance.set("createCombat", Func::from(combat))?;
    instance.set("createEncounter", Func::from(encounter))?;
    instance.set("createSquad", Func::from(squad))?;
    instance.set("createNavGrid", Func::from(navigation))?;
    let simulation = Rc::new(RefCell::new(Simulation::default()));
    let characters = simulation.clone();
    instance.set(
        "characterStates",
        Func::from(move |ctx: Ctx<'js>| {
            TypedArray::new(ctx, characters.borrow().character_states_packet())
        }),
    )?;
    for (name, query) in [
        (
            "raycast",
            Simulation::raycast_packet as fn(&Simulation, &[f32]) -> _,
        ),
        ("sweepSphere", Simulation::sweep_sphere_packet),
        ("overlapSphere", Simulation::overlap_sphere_packet),
    ] {
        let queries = simulation.clone();
        instance.set(
            name,
            Func::from(move |input: TypedArray<'js, f32>| {
                let ctx = input.ctx().clone();
                if input.as_raw().is_none() {
                    return Err(Exception::throw_message(
                        &ctx,
                        "TIDE_INVALID_RAY detached input",
                    ));
                }
                let result = query(&queries.borrow(), input.as_ref())
                    .map_err(|e| Exception::throw_message(&ctx, &e.to_string()))?;
                TypedArray::new(ctx, result)
            }),
        )?;
    }
    instance.set(
        "submit",
        Func::from(move |input: TypedArray<'js, f32>| {
            let ctx = input.ctx().clone();
            if input.as_raw().is_none() {
                return Err(Exception::throw_message(
                    &ctx,
                    "TIDE_INVALID_BATCH detached input",
                ));
            }
            let result = simulation
                .borrow_mut()
                .submit(input.as_ref())
                .map_err(|e| Exception::throw_message(&ctx, &e.to_string()))?;
            TypedArray::new(ctx, result)
        }),
    )?;
    let scene = Rc::new(RefCell::new(SceneState::default()));
    let edits = scene.clone();
    instance.set(
        "syncScene",
        Func::from(move |input: TypedArray<'js, f32>| {
            let ctx = input.ctx();
            if input.as_raw().is_none() {
                return Err(Exception::throw_message(
                    ctx,
                    "TIDE_SCENE_BATCH detached input",
                ));
            }
            edits
                .borrow_mut()
                .sync_batch(input.as_ref())
                .map_err(|e| Exception::throw_message(ctx, &e.to_string()))
        }),
    )?;
    instance.set(
        "sceneSnapshot",
        Func::from(move |ctx: Ctx<'js>| TypedArray::new(ctx, scene.borrow().snapshot())),
    )?;
    Ok(instance)
}

fn trade<'js>(ctx: Ctx<'js>, config: String, saved: String) -> rquickjs::Result<Object<'js>> {
    let batch = tide3d_three::trade::TradeBatch::new(&config, &saved)
        .map_err(|e| Exception::throw_message(&ctx, &e))?;
    let batch = Rc::new(RefCell::new(batch));
    let step = batch.clone();
    let read = batch.clone();
    let out = Object::new(ctx)?;
    out.set(
        "step",
        Func::from(move |ctx: Ctx<'js>, closure: i32, priority: i32| {
            let data = step
                .borrow_mut()
                .step(closure, priority)
                .map_err(|e| Exception::throw_message(&ctx, &e))?;
            TypedArray::new(ctx, data)
        }),
    )?;
    out.set(
        "observe",
        Func::from(move |ctx: Ctx<'js>| TypedArray::new(ctx, read.borrow().observe())),
    )?;
    out.set("snapshot", Func::from(move || batch.borrow().snapshot()))?;
    Ok(out)
}

fn logistics<'js>(
    ctx: Ctx<'js>,
    count: u32,
    seed: u32,
    config: String,
    saved: String,
) -> rquickjs::Result<Object<'js>> {
    let batch = tide3d_three::logistics::LogisticsBatch::new(count, seed, &config, &saved)
        .map_err(|e| Exception::throw_message(&ctx, &e))?;
    let batch = Rc::new(RefCell::new(batch));
    let step = batch.clone();
    let read = batch.clone();
    let out = Object::new(ctx)?;
    out.set(
        "step",
        Func::from(move |ctx: Ctx<'js>, closure: i32, priority: i32| {
            let data = step
                .borrow_mut()
                .step(closure, priority)
                .map_err(|e| Exception::throw_message(&ctx, &e))?;
            TypedArray::new(ctx, data)
        }),
    )?;
    out.set(
        "observe",
        Func::from(move |ctx: Ctx<'js>| TypedArray::new(ctx, read.borrow().observe())),
    )?;
    out.set("snapshot", Func::from(move || batch.borrow().snapshot()))?;
    Ok(out)
}

fn settlement<'js>(
    ctx: Ctx<'js>,
    count: u32,
    seed: u32,
    config: String,
    saved: String,
) -> rquickjs::Result<Object<'js>> {
    let batch = tide3d_three::settlement::SettlementBatch::new(count, seed, &config, &saved)
        .map_err(|e| Exception::throw_message(&ctx, &e))?;
    let batch = Rc::new(RefCell::new(batch));
    let step = batch.clone();
    let read = batch.clone();
    let out = Object::new(ctx)?;
    out.set(
        "step",
        Func::from(move |ctx: Ctx<'js>, closure: i32, hire: bool| {
            let data = step
                .borrow_mut()
                .step(closure, hire)
                .map_err(|e| Exception::throw_message(&ctx, &e))?;
            TypedArray::new(ctx, data)
        }),
    )?;
    out.set(
        "observe",
        Func::from(move |ctx: Ctx<'js>| TypedArray::new(ctx, read.borrow().observe())),
    )?;
    out.set("snapshot", Func::from(move || batch.borrow().snapshot()))?;
    Ok(out)
}

fn network_disposed(ctx: &Ctx<'_>) -> rquickjs::Error {
    Exception::throw_message(ctx, "Network disposed")
}

// Share the same host object with Delivery, including the existing free() lifetime.
// This handle contains only Rust state, no JS values for the collector to trace.
#[derive(rquickjs::class::Trace, rquickjs::JsLifetime)]
#[rquickjs::class]
struct NetworkHandle {
    #[qjs(skip_trace)]
    batch: Rc<RefCell<Option<tide3d_three::network::NetworkBatch>>>,
}

fn network<'js>(
    ctx: Ctx<'js>,
    config: TypedArray<'js, f64>,
    nodes: TypedArray<'js, f64>,
    edges: TypedArray<'js, f64>,
    agents: TypedArray<'js, f64>,
    host: Renderer,
) -> rquickjs::Result<Object<'js>> {
    if [&config, &nodes, &edges, &agents]
        .iter()
        .any(|v| v.as_raw().is_none())
    {
        return Err(Exception::throw_message(&ctx, "Detached network packet"));
    }
    let batch = tide3d_three::network::NetworkBatch::new(
        config.as_ref(),
        nodes.as_ref(),
        edges.as_ref(),
        agents.as_ref(),
    )
    .map_err(|e| Exception::throw_message(&ctx, e))?;
    let network = Rc::new(RefCell::new(Some(batch)));
    let step = network.clone();
    let route = network.clone();
    let planner = network.clone();
    let obj = rquickjs::Class::instance(
        ctx,
        NetworkHandle {
            batch: network.clone(),
        },
    )?
    .into_inner();
    attach_source(&obj, "syncNetwork", network.clone(), host)?;
    let bound = network.clone();
    obj.set(
        "advanceBound",
        Func::from(
            move |ctx: Ctx<'js>, count: f64, closed: f64, windows: TypedArray<'js, f64>| {
                if windows.as_raw().is_none() {
                    return Err(Exception::throw_message(&ctx, "Detached network windows"));
                }
                let packet = crate::phases::simulation(|| {
                    bound
                        .borrow_mut()
                        .as_mut()
                        .ok_or("Network disposed")?
                        .update_bound(count, closed, windows.as_ref())
                })
                .map_err(|e| Exception::throw_message(&ctx, e))?;
                TypedArray::new(ctx, packet)
            },
        ),
    )?;
    let selected = network.clone();
    obj.set(
        "visibleId",
        Func::from(move |ctx: Ctx<'js>, slot: u32| {
            selected
                .borrow()
                .as_ref()
                .ok_or_else(|| network_disposed(&ctx))?
                .visible_id(slot)
                .map_err(|e| Exception::throw_message(&ctx, e))
        }),
    )?;
    let transforms = network.clone();
    obj.set(
        "transforms",
        Func::from(move |ctx: Ctx<'js>| {
            let data = transforms
                .borrow()
                .as_ref()
                .ok_or_else(|| network_disposed(&ctx))?
                .matrices();
            TypedArray::new(ctx, data)
        }),
    )?;
    let assign = network.clone();
    obj.set(
        "identify",
        Func::from(move |ctx: Ctx<'js>, keys: Vec<String>, saved: String| {
            assign
                .borrow_mut()
                .as_mut()
                .ok_or_else(|| network_disposed(&ctx))?
                .identify(&keys, &saved)
                .map_err(|e| Exception::throw_message(&ctx, e))
        }),
    )?;
    let lookup = network.clone();
    obj.set(
        "lookup",
        Func::from(move |ctx: Ctx<'js>, key: String| {
            TypedArray::new(
                ctx.clone(),
                lookup
                    .borrow()
                    .as_ref()
                    .ok_or_else(|| network_disposed(&ctx))?
                    .lookup(&key),
            )
        }),
    )?;
    let save = network.clone();
    obj.set(
        "snapshot",
        Func::from(move |ctx: Ctx<'js>| {
            save.borrow()
                .as_ref()
                .ok_or_else(|| network_disposed(&ctx))?
                .snapshot()
                .map_err(|e| Exception::throw_message(&ctx, e))
        }),
    )?;
    let tier = network.clone();
    obj.set(
        "cruising",
        Func::from(move |ctx: Ctx<'js>| {
            Ok::<_, rquickjs::Error>(
                tier.borrow()
                    .as_ref()
                    .ok_or_else(|| network_disposed(&ctx))?
                    .cruising() as u32,
            )
        }),
    )?;
    let staged = network.clone();
    obj.set(
        "stageClosures",
        Func::from(move |ctx: Ctx<'js>, edges: TypedArray<'js, u32>| {
            if edges.as_raw().is_none() {
                return Err(Exception::throw_message(&ctx, "Detached closure packet"));
            }
            staged
                .borrow_mut()
                .as_mut()
                .ok_or_else(|| network_disposed(&ctx))?
                .stage_closures(edges.as_ref())
                .map_err(|e| Exception::throw_message(&ctx, e))
        }),
    )?;
    obj.set(
        "prepareRoute",
        Func::from(move |ctx: Ctx<'js>, closed: f64| {
            planner
                .borrow_mut()
                .as_mut()
                .ok_or_else(|| network_disposed(&ctx))?
                .prepare_route(closed)
                .map_err(|e| Exception::throw_message(&ctx, e))
        }),
    )?;
    let lanes = network.clone();
    obj.set(
        "nextLanes",
        Func::from(move |ctx: Ctx<'js>, closed: f64| {
            let packet = lanes
                .borrow()
                .as_ref()
                .ok_or_else(|| network_disposed(&ctx))?
                .next_lanes(closed)
                .map_err(|e| Exception::throw_message(&ctx, e))?;
            TypedArray::new(ctx, packet)
        }),
    )?;
    obj.set(
        "route",
        Func::from(move |ctx: Ctx<'js>, from: f64, to: f64, closed: f64| {
            let packet = route
                .borrow()
                .as_ref()
                .ok_or_else(|| network_disposed(&ctx))?
                .path(from, to, closed)
                .map_err(|e| Exception::throw_message(&ctx, e))?;
            TypedArray::new(ctx, packet)
        }),
    )?;
    obj.set(
        "step",
        Func::from(
            move |ctx: Ctx<'js>, closed: f64, x0: f64, z0: f64, x1: f64, z1: f64| {
                let packet = step
                    .borrow_mut()
                    .as_mut()
                    .ok_or_else(|| network_disposed(&ctx))?
                    .advance(closed, [x0, z0, x1, z1])
                    .map_err(|e| Exception::throw_message(&ctx, e))?;
                TypedArray::new(ctx, packet)
            },
        ),
    )?;
    let packed = network.clone();
    obj.set(
        "advancePacked",
        Func::from(
            move |ctx: Ctx<'js>, count: f64, closed: f64, x0: f64, z0: f64, x1: f64, z1: f64| {
                let packet = packed
                    .borrow_mut()
                    .as_mut()
                    .ok_or_else(|| network_disposed(&ctx))?
                    .packed(count, closed, [x0, z0, x1, z1])
                    .map_err(|e| Exception::throw_message(&ctx, e))?;
                TypedArray::new(ctx, packet)
            },
        ),
    )?;
    let advance = network.clone();
    obj.set(
        "advance",
        Func::from(
            move |ctx: Ctx<'js>, count: f64, closed: f64, x0: f64, z0: f64, x1: f64, z1: f64| {
                let packet = advance
                    .borrow_mut()
                    .as_mut()
                    .ok_or_else(|| network_disposed(&ctx))?
                    .advance_many(count, closed, [x0, z0, x1, z1])
                    .map_err(|e| Exception::throw_message(&ctx, e))?;
                TypedArray::new(ctx, packet)
            },
        ),
    )?;
    obj.set(
        "observe",
        Func::from(move |ctx: Ctx<'js>, x0: f64, z0: f64, x1: f64, z1: f64| {
            let packet = network
                .borrow()
                .as_ref()
                .ok_or_else(|| network_disposed(&ctx))?
                .read([x0, z0, x1, z1])
                .map_err(|e| Exception::throw_message(&ctx, e))?;
            TypedArray::new(ctx, packet)
        }),
    )?;
    Ok(obj)
}

// The JS object owns its simulation. Drawing borrows the renderer until
// the upload returns. Freeing a world invalidates all of its closures.
fn attach_source<'js, T: tide3d_three::InstanceSource + 'static>(
    obj: &Object<'js>,
    method: &'static str,
    world: Rc<RefCell<Option<T>>>,
    host: Renderer,
) -> rquickjs::Result<()> {
    let source = world.clone();
    obj.set(
        method,
        Func::from(
            move |ctx: Ctx<'js>, id: u32, slot: u32, parent: TypedArray<'js, f32>| {
                if parent.as_raw().is_none() {
                    return Err(Exception::throw_message(
                        &ctx,
                        "Detached instance transform",
                    ));
                }
                let source = source.borrow();
                let batch = source
                    .as_ref()
                    .ok_or_else(|| Exception::throw_message(&ctx, "Instance source disposed"))?;
                let renderer = host
                    .upgrade()
                    .ok_or_else(|| Exception::throw_message(&ctx, "Missing instance renderer"))?;
                let mut renderer = renderer.borrow_mut();
                let bytes = renderer
                    .bridge
                    .sync_source(id, slot, parent.as_ref(), batch)
                    .map_err(|e| Exception::throw_message(&ctx, &e))?;
                renderer.bytes += bytes;
                Ok::<_, rquickjs::Error>(bytes)
            },
        ),
    )?;
    obj.set(
        "free",
        Func::from(move || {
            world.borrow_mut().take();
        }),
    )?;
    Ok(())
}
fn flow_disposed(ctx: &Ctx<'_>) -> rquickjs::Error {
    Exception::throw_message(ctx, "Flow disposed")
}

fn flow<'js>(
    ctx: Ctx<'js>,
    options: TypedArray<'js, f64>,
    agents: TypedArray<'js, f64>,
    host: Renderer,
) -> rquickjs::Result<Object<'js>> {
    if options.as_raw().is_none() || agents.as_raw().is_none() {
        return Err(Exception::throw_message(&ctx, "Detached flow packet"));
    }
    let batch = tide3d_three::flow::FlowBatch::new(options.as_ref(), agents.as_ref())
        .map_err(|e| Exception::throw_message(&ctx, &e))?;
    let batch = Rc::new(RefCell::new(Some(batch)));
    let step = batch.clone();
    let bind = batch.clone();
    let read = batch.clone();
    let obj = Object::new(ctx)?;
    attach_source(&obj, "syncFlow", batch.clone(), host)?;
    let bound = batch.clone();
    obj.set(
        "advanceBound",
        Func::from(
            move |ctx: Ctx<'js>, advance: bool, closed: bool, start: f64, span: f64| {
                let data = crate::phases::simulation(|| {
                    bound
                        .borrow_mut()
                        .as_mut()
                        .ok_or_else(|| flow_disposed(&ctx))?
                        .update_bound(advance, closed, start, span)
                        .map_err(|e| Exception::throw_message(&ctx, &e))
                })?;
                TypedArray::new(ctx, data)
            },
        ),
    )?;
    obj.set(
        "step",
        Func::from(move |ctx: Ctx<'js>, closed: bool, start: f64, span: f64| {
            let packet = step
                .borrow_mut()
                .as_mut()
                .ok_or_else(|| flow_disposed(&ctx))?
                .step(closed, start, span);
            TypedArray::new(ctx, packet)
        }),
    )?;
    obj.set(
        "observe",
        Func::from(move |ctx: Ctx<'js>, start: f64, span: f64| {
            let packet = read
                .borrow()
                .as_ref()
                .ok_or_else(|| flow_disposed(&ctx))?
                .observe(start, span);
            TypedArray::new(ctx, packet)
        }),
    )?;
    obj.set(
        "bindPath",
        Func::from(
            move |ctx: Ctx<'js>, tangent: f64, xyz: TypedArray<'js, f64>| {
                if xyz.as_raw().is_none() {
                    return Err(Exception::throw_message(&ctx, "Detached path samples"));
                }
                bind.borrow_mut()
                    .as_mut()
                    .ok_or_else(|| flow_disposed(&ctx))?
                    .bind_path(tangent, xyz.as_ref())
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    obj.set(
        "matrices",
        Func::from(move |ctx: Ctx<'js>, start: f64, span: f64| {
            let matrices = batch
                .borrow()
                .as_ref()
                .ok_or_else(|| flow_disposed(&ctx))?
                .transforms(start, span)
                .map_err(|e| Exception::throw_message(&ctx, &e))?;
            TypedArray::new(ctx, matrices)
        }),
    )?;
    Ok(obj)
}

fn traffic<'js>(
    ctx: Ctx<'js>,
    options: TypedArray<'js, f64>,
    saved: TypedArray<'js, u32>,
) -> rquickjs::Result<Object<'js>> {
    if options.as_raw().is_none() || saved.as_raw().is_none() {
        return Err(Exception::throw_message(&ctx, "Detached traffic packet"));
    }
    let batch = tide3d_three::traffic::TrafficBatch::new(options.as_ref(), saved.as_ref())
        .map_err(|e| Exception::throw_message(&ctx, &e))?;
    let batch = Rc::new(RefCell::new(batch));
    let step = batch.clone();
    let read = batch.clone();
    let out = Object::new(ctx)?;
    out.set(
        "step",
        Func::from(move |ctx: Ctx<'js>, closed: bool| {
            TypedArray::new(ctx, step.borrow_mut().step(closed))
        }),
    )?;
    out.set(
        "observe",
        Func::from(move |ctx: Ctx<'js>| TypedArray::new(ctx, read.borrow().observe())),
    )?;
    out.set(
        "snapshot",
        Func::from(move |ctx: Ctx<'js>| TypedArray::new(ctx, batch.borrow().snapshot())),
    )?;
    Ok(out)
}

fn combat<'js>(ctx: Ctx<'js>, row: TypedArray<'js, f64>) -> rquickjs::Result<Object<'js>> {
    if row.as_raw().is_none() {
        return Err(Exception::throw_message(&ctx, "Detached combat packet"));
    }
    let combat = tide3d_three::combat::CombatBattle::new(row.as_ref())
        .map_err(|e| Exception::throw_message(&ctx, &e))?;
    let battle = Rc::new(RefCell::new(combat));
    let read = battle.clone();
    let out = Object::new(ctx)?;
    out.set(
        "observe",
        Func::from(move |ctx: Ctx<'js>| TypedArray::new(ctx, read.borrow().observe())),
    )?;
    out.set(
        "step",
        Func::from(
            move |distances: TypedArray<'js, f64>, target: f64, attack: bool, dodge: bool| {
                let ctx = distances.ctx();
                if distances.as_raw().is_none() {
                    return Err(Exception::throw_message(ctx, "Detached combat distances"));
                }
                let result = battle
                    .borrow_mut()
                    .step(distances.as_ref(), target, attack, dodge)
                    .map_err(|e| Exception::throw_message(ctx, &e))?;
                TypedArray::new(ctx.clone(), result)
            },
        ),
    )?;
    Ok(out)
}

fn encounter<'js>(ctx: Ctx<'js>, row: TypedArray<'js, f64>) -> rquickjs::Result<Object<'js>> {
    if row.as_raw().is_none() {
        return Err(Exception::throw_message(&ctx, "Detached encounter packet"));
    }
    let encounter = tide3d_three::encounter::Duel::new(row.as_ref())
        .map_err(|e| Exception::throw_message(&ctx, &e))?;
    let duel = Rc::new(RefCell::new(encounter));
    let read = duel.clone();
    let out = Object::new(ctx)?;
    out.set(
        "observe",
        Func::from(move |ctx: Ctx<'js>| TypedArray::new(ctx, read.borrow().observe())),
    )?;
    out.set(
        "step",
        Func::from(move |ctx: Ctx<'js>, distance: f64, assist: bool| {
            let result = duel
                .borrow_mut()
                .step(distance, assist)
                .map_err(|e| Exception::throw_message(&ctx, &e))?;
            TypedArray::new(ctx, result)
        }),
    )?;
    Ok(out)
}

fn squad<'js>(ctx: Ctx<'js>, row: TypedArray<'js, f64>) -> rquickjs::Result<Object<'js>> {
    if row.as_raw().is_none() {
        return Err(Exception::throw_message(&ctx, "Detached squad packet"));
    }
    let squad = tide3d_three::squad::SquadBattle::new(row.as_ref())
        .map_err(|e| Exception::throw_message(&ctx, &e))?;
    let battle = Rc::new(RefCell::new(squad));
    let read = battle.clone();
    let out = Object::new(ctx)?;
    out.set(
        "observe",
        Func::from(move |ctx: Ctx<'js>| TypedArray::new(ctx, read.borrow().observe())),
    )?;
    out.set(
        "step",
        Func::from(move |distances: TypedArray<'js, f64>, bonus: f64| {
            let ctx = distances.ctx();
            if distances.as_raw().is_none() {
                return Err(Exception::throw_message(ctx, "Detached squad distances"));
            }
            let result = battle
                .borrow_mut()
                .step(distances.as_ref(), bonus)
                .map_err(|e| Exception::throw_message(ctx, &e))?;
            TypedArray::new(ctx.clone(), result)
        }),
    )?;
    Ok(out)
}

// The closures own the grid, not the simulation factory or any JS context.
fn navigation<'js>(ctx: Ctx<'js>, width: u32, height: u32) -> rquickjs::Result<Object<'js>> {
    let grid = tide3d_three::navigation::Navigation::new(width, height)
        .map_err(|e| Exception::throw_message(&ctx, &e))?;
    let grid = Rc::new(RefCell::new(grid));
    let out = Object::new(ctx)?;
    let edits = grid.clone();
    out.set(
        "setBlocked",
        Func::from(move |cells: TypedArray<'js, u32>, blocked: bool| {
            let ctx = cells.ctx();
            if cells.as_raw().is_none() {
                return Err(Exception::throw_message(ctx, "Detached navigation input"));
            }
            edits
                .borrow_mut()
                .set_blocked(cells.as_ref(), blocked)
                .map_err(|e| Exception::throw_message(ctx, &e))
        }),
    )?;
    let query = grid.clone();
    out.set(
        "isBlocked",
        Func::from(move |index: u32| query.borrow().is_blocked(index)),
    )?;
    out.set(
        "path",
        Func::from(move |ctx: Ctx<'js>, start: u32, goal: u32| {
            TypedArray::new(ctx, grid.borrow().path(start, goal))
        }),
    )?;
    Ok(out)
}

#[test]
fn moving_platform_and_character_share_the_quickjs_snapshot() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        let passed = ctx
            .eval::<bool, _>(
                r#"
            const world = createSimulation();
            world.submit(new Float32Array([2,0, 8,0,0,0,-18,0,0,0,0,
                14,1,1,0,0.9,0,0.6,1.8,0.6, 15,2,1,0,-0.5,0,2,1,2]));
            const initial = world.characterStates();
            const riding = world.submit(new Float32Array([2,1,16,2,1,0.1,-0.5,0,0,0,0]));
            const jumping = world.submit(new Float32Array([2,2,
                16,2,1,0.2,-0.5,0,0,0,0, 5,1,1,0,6,0,0,0,0]));
            initial instanceof Float32Array && initial.join() === '2,0,1,1,1,1,2,1' &&
                Math.abs(riding[7] - 0.1) < 0.001 && Math.abs(jumping[7] - 0.1) < 0.001 &&
                jumping[11] > 5 && world.characterStates().join() === '2,2,1,1,1,0,0,0' &&
                createSimulation().characterStates().join() === '2,0,0'
        "#,
            )
            .unwrap();
        assert!(passed);
    });
}

#[test]
fn independent_headless_worlds_and_retry() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        let passed = ctx
            .eval::<bool, _>(
                r#"
            const game = createSimulation();
            const start = game.submit(new Float32Array([2,0, 2,1,1, 0,0,0, 1,1,1]));
            let message;
            try { game.submit(new Float32Array([2,1, 7,1,2, 0,0,0, 0,0,0])); }
            catch (error) { message = error.message; }
            const batch = new Float32Array([0,2,1, 4,1,1, 60,0,0, 0,0,0]);
            const step = game.submit(batch.subarray(1));
            start instanceof Float32Array && start[0] === 2 && start[7] === 0 && step[7] === 1 &&
                message.includes('TIDE_STALE_HANDLE') &&
                createSimulation().submit(new Float32Array([2,0]))[2] === 0
        "#,
            )
            .unwrap();
        assert!(passed);
    });
}

#[test]
fn scene_state_precedes_physics_and_keeps_queries_independent() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        let passed = ctx
            .eval::<bool, _>(
                r#"
            const world = createSimulation();
            const row = (id, parent, x) => [1,id,parent,1, 1,0,0,0, 0,1,0,0, 0,0,1,0, x,0,0,1];
            world.syncScene(new Float32Array([1,0, ...row(1,2,5), ...row(2,0,-3)]));
            const initial = world.sceneSnapshot();
            world.submit(new Float32Array([2,0]));
            world.syncScene(new Float32Array([1,2, ...row(2,0,4)]));
            let rejected = false;
            try { world.syncScene(new Float32Array([1,3, ...row(2,1,5)])); }
            catch (err) { rejected = err.message.includes('TIDE_SCENE_CYCLE'); }
            const pose = world.sceneSnapshot();
            rejected && initial instanceof Float32Array && initial[18] === 2 &&
                pose[1] === 2 && pose[18] === 9 && createSimulation().sceneSnapshot()[2] === 0
        "#,
            )
            .unwrap();
        assert!(passed);
    });
}

#[test]
fn navigation_routes_in_quickjs_without_a_renderer() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        let passed = ctx
            .eval::<bool, _>(
                r#"
            const map = createSimulation().createNavGrid(4, 3);
            const cells = new Uint32Array([0, 1, 5, 9, 11]).subarray(1, 4);
            const edited = map.setBlocked(cells, true) && !map.setBlocked(cells, true);
            const blocked = map.isBlocked(5) && map.path(4, 7).length === 0;
            let rejected = false;
            try { map.setBlocked(new Uint32Array([4, 12]), true); }
            catch(e) { rejected = true; }
            map.setBlocked(new Uint32Array([5]), false);
            const path = map.path(4, 7);
            edited && blocked && rejected && path instanceof Uint32Array &&
                path.join(',') === '4,5,6,7' && !createSimulation().createNavGrid(4, 3).isBlocked(1)
        "#,
            )
            .unwrap();
        assert!(passed);
    });
}

#[test]
fn encounter_in_quickjs_resumes_without_duplicate_hits() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        let passed = ctx
            .eval::<bool, _>(
                r#"
            const row = new Float64Array([91, 1,10,2,.5,12,1,1,2,3]).subarray(1);
            const fight = createSimulation().createEncounter(row);
            const first = fight.step(2, true);
            const restored = createSimulation().createEncounter(
                new Float64Array([...row, ...first.subarray(0, 6)]));
            let rejected = false;
            try { restored.step(-1, false); } catch (e) { rejected = true; }
            restored.observe() instanceof Uint32Array && rejected &&
              first.join() === '9,7,1,30,60,30,2,1,3' &&
              restored.step(1, true).join() === '9,7,1,29,59,29,0,0,0' &&
              fight.step(3, true).join() === '9,7,0,29,59,29,0,0,0'
        "#,
            )
            .unwrap();
        assert!(passed);
    });
}

#[test]
fn squad_in_quickjs_restores_a_shared_focus_without_replaying_hits() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        let passed = ctx.eval::<bool, _>(r#"
            const rules = new Float64Array([0, 1,2,2, 10,2,.5,2, 10,2,.5,2, 10,1,1,1, 10,1,1,1]).subarray(1);
            const matrix = new Float64Array([0, 2,2, 8,2]).subarray(1);
            const battle = createSimulation().createSquad(rules);
            const first = battle.step(matrix, 3);
            const restored = createSimulation().createSquad(new Float64Array([...rules, ...first.subarray(0,13)]));
            let rejected = false;
            try { restored.step(matrix, 0.5); } catch(e) { rejected = true; }
            rejected && first instanceof Uint32Array &&
              first.join() === '0,10,4,30,10,4,30,10,1,0,3,1,0,0,4,3,1,4,2,2,4,2' &&
              restored.observe().join() === first.subarray(0,13).join() &&
              restored.step(matrix,0).join() === '0,10,4,29,10,4,29,10,1,0,3,1,0'
        "#).unwrap();
        assert!(passed);
    });
}

#[test]
fn squad_roles_in_quickjs_apply_heals_and_restore_threat() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        let passed=ctx.eval::<bool,_>(r#"
          const rules = new Float64Array([2,2,1, 20,1,0.08,2,2,0, 10,1,0.016,2,3,10, 30,7,0.016,2,0,0]);
          const distances = new Float64Array([1,1,1,0]);
          const original = createSimulation().createSquad(rules);
          original.step(distances,0);
          const saved = original.observe();
          const copy = createSimulation().createSquad(new Float64Array([...rules,...saved]));
          const next = original.step(distances,0);
          saved[1] === 13 && saved[4]===4 && saved[12]===1 &&
            next.join()===copy.step(distances,0).join() &&
            next.slice(16).join()==='2,1,0,7,3,2,7,0' &&
            next[1]===20 && next[6]===3 && next[9]===8 && next[10]===7 && next[12]===2
        "#).unwrap();
        assert!(passed);
    });
}

#[test]
fn raycast_uses_the_same_quickjs_world_and_preserves_the_tick() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        assert!(
            ctx.eval::<bool, _>(
                r#"
            const sim = createSimulation();
            const ray = [2, 0,6,0, 0,-2,0, 9,0];
            const query = new Float32Array([...ray, 65535,65535]);
            sim.submit(new Float32Array([2,0, 10,3,1, 0,1,0, 4,2,4]));
            const hit = sim.raycast(query);
            const ball = sim.sweepSphere(new Float32Array([...ray, 0.5, 65535,65535]));
            const overlap = sim.overlapSphere(new Float32Array([2, 0,1,0, 0.2,0,1,0]));
            overlap instanceof Float32Array && overlap.join() === '2,3,1' &&
            ball instanceof Float32Array && ball.length === 10 && ball[0] === 2 && ball[1] === 3 &&
                Math.abs(ball[3] - (5 - Math.sqrt(5) / 4)) < 1e-3 &&
                Math.abs(ball[4] - Math.sqrt(5) / 10) < 1e-3 &&
            hit instanceof Float32Array && hit.length === 10 && hit[0] === 2 && hit[1] === 3 &&
                hit[3] === 5 && hit[5] === 1 && hit[7] < 0 && hit[8] > 0 &&
                createSimulation().raycast(query).length === 1 &&
                sim.submit(new Float32Array([2,1]))[1] === 1
        "#
            )
            .unwrap()
        );
    });
}

#[test]
fn combat_in_quickjs_preserves_aim_and_warning_ticks_across_invalid_steps() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        let passed = ctx.eval::<bool, _>(r#"
            const rules = new Float64Array([99, 1, 5,1,5,2,2,3,2,4, 1,1,2,1,2,1, 2,1,2,1,2,1]).subarray(1);
            const fight = createSimulation().createCombat(rules);
            const near = new Float64Array([99, 1,1]).subarray(1);
            const first = fight.step(near, 2, true, false);
            let rejected = false;
            try { fight.step(near, 3, true, true); } catch (e) { rejected = true; }
            const still = fight.observe();
            const dodge = fight.step(near, 1, true, true);
            const kill = fight.step(near, 1, true, false);
            rejected && first instanceof Uint32Array &&
              first.join() === '1,5,1,0,2,0,0,0,1,2,0,0,0,0,0,1,1,0,1,0,1,0,0,1,0' &&
              still[0] === 1 && still[8] === 0 && still[18] === 1 &&
              dodge.join() === '2,5,1,0,1,0,2,4,0,0,0,0,1,1,0,1,1,2,0,1,1,0,2,0,1' &&
              kill.join() === '3,5,1,1,2,0,1,3,1,1,1,0,0,0,0,0,0,0,0,0,1,0,1,0,0' &&
              createSimulation().createCombat(rules).observe()[0] === 0
        "#).unwrap();
        assert!(passed);
    });
}

#[test]
fn flow_window_and_instance_transforms() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        let ok=ctx.eval::<bool,_>(r#"
        const sim = createSimulation();
        const world = sim.createFlow(new Float64Array([100,2,4,3,1,40,60,1]),new Float64Array([5,-1,10,0,50,-1,8,0]));
        world.bindPath(1,new Float64Array([0,0,0,0,0,-25,25,0,-25,25,0,0]));
        const a = world.observe(0,15);
        const m = world.matrices(0,15);
        const b = world.step(false,0,0);
        a instanceof Float64Array && a.length===11 && a[5]===0 && m instanceof Float32Array && m.length===16 && m[12]===-2 && m[14]===-5 && b.length===5 && b[0]===1 && world.observe(0,100).length===17
        "#).unwrap();
        assert!(ok);
    });
}

#[test]
fn bound_flow_summary_and_release_in_quickjs() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx|{
        bind(&ctx.globals()).unwrap();
        let ok=ctx.eval::<bool,_>(r#"
          const flow=createSimulation().createFlow(new Float64Array([100,2,4,3,1,40,60,1]),new Float64Array([5,-1,10,0,50,-1,8,0]));
          flow.bindPath(1,new Float64Array([0,0,0,0,0,-25,25,0,-25,25,0,0]));
          const summary=flow.advanceBound(true,false,0,15);
          const ignored=flow.advanceBound(false,false,0,0);
          let noGpu=false,disposed=false;
          try {flow.syncFlow(1,0,new Float32Array(16))}catch(e){noGpu=/Missing instance renderer/.test(e.message)}
          flow.free();flow.free();
          try {flow.advanceBound(true,false,0,1)}catch(e){disposed=/disposed/.test(e.message)}
          noGpu && disposed && summary.byteLength===48 && summary[0]===1 && summary[5]===1 && ignored[0]===1 && ignored[5]===0
        "#).unwrap();
        assert!(ok);
    });
}

#[test]
fn traffic_frame_and_snapshot_survive_quickjs_round_trip() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        let passed = ctx
            .eval::<bool, _>(
                r#"
            const opts = new Float64Array([1,48,0,0,0,1,16]);
            const fleet = createSimulation().createTraffic(opts, new Uint32Array(0));
            for(let i=0;i<180;i++) fleet.step(i>=35);
            const frame = fleet.observe();
            const header = new Uint32Array(frame.buffer,frame.byteOffset,12);
            const copy = createSimulation().createTraffic(opts, fleet.snapshot());
            frame instanceof Float32Array && frame.length===12+16*48 &&
            header[2]===180 && header[4]===8 && header[6]===6 && header[11]===2285486249 &&
            fleet.step(false).join()===copy.step(false).join()
        "#,
            )
            .unwrap();
        assert!(passed);
    });
}

#[test]
fn network_routes_and_local_observation_in_quickjs() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        let passed = ctx
            .eval::<bool, _>(
                r#"
            const sim = createSimulation();
            const batch = sim.createNetwork(
              new Float64Array([1,4]),
              new Float64Array([0,0,20,0,40,0]),
              new Float64Array([0,1,1,2]),
              new Float64Array([0,1,10,12,2])
            );
            batch.prepareRoute(1);
            const open = batch.route(0,2,-1);
            const blocked = batch.route(0,2,1);
            const lanes = batch.nextLanes(1);
            batch.prepareRoute(1);
            const untouched = batch.observe(-Infinity,-Infinity,Infinity,Infinity);
            const local = batch.step(1,-5,-5,5,5);
            const full = batch.observe(-Infinity,-Infinity,Infinity,Infinity);
            lanes instanceof Uint32Array && lanes[1]===0 && lanes[2]===0xffffffff &&
              open instanceof Float64Array && open.join() === '0,1,2' &&
              untouched[0]===0 && untouched[3]===0 && untouched[8]===10 &&
              blocked.length===0 && local.length===7 && local[3]===1 &&
              full instanceof Float64Array && full.length===18 && full[0]===1 &&
              full[8]===10.2 && full[9]===1 && full[10]===1 && full[11]===0
        "#,
            )
            .unwrap();
        assert!(passed);
    });
}

#[test]
fn bound_network_views_and_disposal_in_quickjs() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        let passed = ctx
            .eval::<bool, _>(
                r#"
            const numbers = a => new Float64Array(a);
            const world = createSimulation().createNetwork(
              numbers([1,4]), numbers([0,0,40,0,80,0]), numbers([0,1,1,2]),
              numbers([0,1,20,12,2, 2,1,20,12,0])
            );
            world.identify(['a','b'],'');
            const view = numbers([100,100,101,101,40,-5,80,5]);
            const summary = world.advanceBound(1,-1,view);
            const same = world.visibleId(0)===1 && world.cruising()===2 &&
              world.transforms()[12]===Math.fround(world.lookup('b')[1]);
            function fails(fn, pattern) {
              try { fn() } catch(e) { return pattern.test(e.message) }
              return false;
            }
            const draw = () => world.syncNetwork(1,0,new Float32Array(16));
            const missing = fails(draw, /Missing instance renderer/);
            world.free();
            world.free();
            same && missing && summary.byteLength===72 && summary[0]===1 &&
              summary[7]===1 && summary[8]===2 &&
              [draw, world.snapshot, world.transforms, () => world.lookup('a'),
               () => world.advanceBound(1,-1,view), () => world.visibleId(0)]
                .every(fn => fails(fn,/disposed/))
        "#,
            )
            .unwrap();
        assert!(passed);
    });
}

#[test]
fn named_network_movement_survives_quickjs_recreation() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        bind(&ctx.globals()).unwrap();
        let passed = ctx
            .eval::<bool, _>(
                r#"
          const robot=[0,1,10,12,2], drone=[2,1,10,12,0];
          const open=(agents,ids,saved='')=>{
            const batch=createSimulation().createNetwork(
              new Float64Array([1,4]),new Float64Array([0,0,20,0,40,0]),
              new Float64Array([0,1,1,2]),new Float64Array(agents)
            );
            batch.identify(ids,saved);
            return batch;
          };
          const a=open([...robot,...drone],['甲','乙']);
          const empty=a.advance(42,-1,100,100,101,101);
          const b=open([...drone,...robot],['乙','甲'],a.snapshot());
          const sample=b.lookup('甲');
          a.advance(60,1,100,100,101,101);
          b.advance(60,1,-100,-100,100,100);
          empty.length===7 && sample instanceof Float64Array &&
            sample.length===11 && sample[0]===1 && b.lookup('missing').length===0 &&
            b.snapshot()===a.snapshot()
        "#,
            )
            .unwrap();
        assert!(passed);
    });
}
