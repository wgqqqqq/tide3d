use crate::bridge_profile::Simulation as Func;
use rquickjs::{Ctx, Exception, Object};
use std::{cell::RefCell, rc::Rc};
use tide3d_three::delivery::DeliveryLedger;

pub(super) fn create<'js>(
    ctx: Ctx<'js>,
    config: String,
    saved: String,
) -> rquickjs::Result<Object<'js>> {
    let ledger =
        DeliveryLedger::new(&config, &saved).map_err(|e| Exception::throw_message(&ctx, &e))?;
    let handle = Rc::new(RefCell::new(Some(ledger)));
    let out = Object::new(ctx)?;
    let write = handle.clone();
    out.set(
        "observe",
        Func::from(
            move |ctx: Ctx<'js>, tick: f64, order: String, carrier: String, x: f64, z: f64| {
                write
                    .borrow_mut()
                    .as_mut()
                    .ok_or_else(|| "Delivery ledger disposed".to_owned())
                    .and_then(|l| l.observe(tick, &order, &carrier, x, z))
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    let fleet = handle.clone();
    out.set(
        "observeNetwork",
        Func::from(
            move |ctx: Ctx<'js>, network: rquickjs::Class<'js, super::NetworkHandle>| {
                let source = network.try_borrow()?;
                let batch = source.batch.borrow();
                let world = batch
                    .as_ref()
                    .ok_or_else(|| super::network_disposed(&ctx))?;
                fleet
                    .borrow_mut()
                    .as_mut()
                    .ok_or_else(|| "Delivery ledger disposed".to_owned())
                    .and_then(|ledger| ledger.observe_network(world))
                    .map_err(|e| Exception::throw_message(&ctx, &e))
            },
        ),
    )?;
    for (key, query) in [
        (
            "stock",
            DeliveryLedger::stock as fn(&DeliveryLedger, &str) -> _,
        ),
        ("arrival", DeliveryLedger::arrival),
    ] {
        let read = handle.clone();
        out.set(
            key,
            Func::from(move |ctx: Ctx<'js>, id: String| {
                let state = read.borrow();
                let ledger = state
                    .as_ref()
                    .ok_or_else(|| Exception::throw_message(&ctx, "Delivery ledger disposed"))?;
                query(ledger, &id).map_err(|e| Exception::throw_message(&ctx, &e))
            }),
        )?;
    }
    let check = handle.clone();
    out.set(
        "assertAt",
        Func::from(move |ctx: Ctx<'js>, tick: f64| {
            let state = check.borrow();
            let ledger = state
                .as_ref()
                .ok_or_else(|| Exception::throw_message(&ctx, "Delivery ledger disposed"))?;
            ledger
                .validate_at(tick)
                .map_err(|e| Exception::throw_message(&ctx, &e))
        }),
    )?;
    let save = handle.clone();
    out.set(
        "snapshot",
        Func::from(move |ctx: Ctx<'js>| {
            save.borrow()
                .as_ref()
                .map(DeliveryLedger::snapshot)
                .ok_or_else(|| Exception::throw_message(&ctx, "Delivery ledger disposed"))
        }),
    )?;
    out.set(
        "free",
        Func::from(move || {
            handle.borrow_mut().take();
        }),
    )?;
    Ok(out)
}

#[test]
fn fixed_step_delivery_survives_recreation_and_rejects_disposed_handles() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        super::bind(&ctx.globals()).unwrap();
        let ok=ctx.eval::<bool,_>(r#"
            const config = JSON.stringify({
              sites:[{id:"A",x:0,z:0,radius:1,stock:8},{id:"B",x:10,z:0,radius:1}],
              orders:[{id:"p",carrier:"c",from:"A",to:"B",quantity:5}]
            });
            const sim = createSimulation();
            const batch = sim.createDelivery(config,"");
            const rejected = fn => {try { fn(); return false; } catch (e) { return true; }};
            const invalid = [0,-1,0.5,NaN,Infinity,2**53].every(t=> rejected(()=>batch.observe(t,"p","c",10,0)));
            const pending = !batch.observe(1,"p","c",8,0) && batch.arrival("p")===0 && batch.stock("A")===3;
            batch.assertAt(1);
            const stale = rejected(()=>batch.assertAt(2));
            const copy = sim.createDelivery(config,batch.snapshot());
            batch.free(); batch.free();
            const disposed = rejected(()=>batch.stock("A")) && rejected(()=>batch.snapshot()) &&
              rejected(()=>batch.observe(2,"p","c",9,0));
            const accepted = copy.observe(2,"p","c",9,0);
            copy.assertAt(3);
            stale && invalid && pending && disposed && rejected(()=>batch.assertAt(1)) &&
              accepted && rejected(()=>copy.assertAt(1)) &&
              !copy.observe(2,"p","c",9,0) && copy.stock("B")===5 && copy.arrival("p")===2
        "#).unwrap();
        assert!(ok);
    });
}

#[test]
fn delivery_borrows_the_named_network_and_rejects_freed_handles() {
    let rt = rquickjs::Runtime::new().unwrap();
    let context = rquickjs::Context::full(&rt).unwrap();
    context.with(|ctx| {
        super::bind(&ctx.globals()).unwrap();
        let ok = ctx
            .eval::<bool, _>(
                r#"
            const sim = createSimulation();
            const ledger = sim.createDelivery(JSON.stringify({
                sites: [{id:'a',x:0,z:0,radius:2,stock:2},{id:'b',x:20,z:0,radius:2}],
                orders: [{id:'load',carrier:'car',from:'a',to:'b',quantity:2}]
            }), '');
            const flow = sim.createNetwork(new Float64Array([0.5,1]), new Float64Array([0,0,20,0]),
                new Float64Array([0,1]), new Float64Array([0,1,18,30,1]));
            const rejected = (fn) => { try { fn(); return false; } catch { return true; } };
            flow.identify(['car'], '');
            const zero = rejected(() => ledger.observeNetwork(flow));
            flow.step(-1, 100,100,110,110);
            const first = ledger.observeNetwork(flow);
            const again = ledger.observeNetwork(flow);
            flow.free();
            zero && first === 1 && again === 0 && ledger.arrival('load') === 1 &&
              ledger.stock('b') === 2 && rejected(() => ledger.observeNetwork(flow))
        "#,
            )
            .unwrap();
        assert!(ok);
    });
}
