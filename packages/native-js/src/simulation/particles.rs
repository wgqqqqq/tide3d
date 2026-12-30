use rquickjs::{Ctx, Exception, Object, Result, TypedArray};
use tide3d::simulation::ParticleStep;

// Only the active input prefix crosses the boundary. Never mutate memory
// borrowed from QuickJS. Publish two contiguous, bounded output spans.
pub(super) fn step<'js>(
    ctx: Ctx<'js>,
    data: TypedArray<'js, f32>,
    dt: f64,
    gravity: f64,
    lifetime: f64,
    size: f64,
    stretch: f64,
) -> Result<Object<'js>> {
    if data.as_raw().is_none() || data.len() > 8192 * 7 || !data.len().is_multiple_of(7) {
        return Err(Exception::throw_message(&ctx, "Invalid particle buffer"));
    }
    let input: &[f32] = data.as_ref();
    let count = input.len() / 7;
    let mut rows = input.to_vec();
    let mut matrices = vec![0.; count * 16];
    let params = ParticleStep {
        gravity,
        lifetime,
        size,
        stretch,
    };
    let (live, written) = params
        .prepare(
            dt,
            rows.as_chunks_mut::<7>().0,
            matrices.as_chunks_mut::<16>().0,
        )
        .map_err(|err| Exception::throw_message(&ctx, err))?;
    matrices.truncate(written * 16);
    let out = Object::new(ctx.clone())?;
    out.set("count", live)?;
    out.set("state", TypedArray::new(ctx.clone(), rows)?)?;
    out.set("matrices", TypedArray::new(ctx, matrices)?)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use rquickjs::{Context, Runtime};

    #[test]
    fn particle_step_matches_script_stores_and_compaction() {
        let rt = Runtime::new().unwrap();
        let context = Context::full(&rt).unwrap();
        context.with(|ctx| {
            super::super::bind(&ctx.globals()).unwrap();
            ctx.eval::<(), _>(
                r#"
                const n = 67, dt = 1/60, g = -2.6, life = .8;
                const p = Float32Array.from({length: n*7}, (_,i) => Math.sin(i) * .65);
                const matrices = new Float32Array(16*n), actual = matrices.slice();
                let live = n;
                function same(a,b) {
                    return a.length === b.length && a.every((v,i) => Object.is(v,b[i]));
                }
                for(let tick=0;tick<90 && live;tick++) {
                    const before = p.slice(0,live*7);
                    const next = stepParticles(before,dt,g,life,.14,1.3);
                    if (!same(before,p.subarray(0,before.length))) throw Error('input mutated');
                    for(let i=live-1;i>=0;i--) {
                        const j=7*i;
                        p[j+6]+=dt;
                        if (p[j+6]>=life) {
                            if(i===--live) continue;
                            p.copyWithin(j,live*7,live*7+7);
                        } else {
                            p[j]+=dt*p[j+3];
                            p[j+1]+=dt*(p[j+4]+.5*dt*g);
                            p[j+2]+=dt*p[j+5];
                            p[j+4]+=dt*g;
                        }
                        const s=.14*(1-p[j+6]/life);
                        matrices.set([s,0,0,0, 0,1.3*s,0,0, 0,0,s,0, p[j],p[j+1],p[j+2],1],16*i);
                    }
                    actual.set(next.matrices);
                    if (live!==next.count || !same(next.state,p.subarray(0,before.length)) ||
                        !same(actual,matrices)) throw Error('particle mismatch at '+tick);
                }
                if(live) throw Error('unexpired');
                let rejected=false;
                try { stepParticles(new Float32Array(6),dt,g,life,.14,1.3); }
                catch { rejected=true; }
                if(!rejected) throw Error('truncated row');
            "#,
            )
            .unwrap();
        });
    }
}
