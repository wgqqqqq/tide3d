//! Optional, per-runtime timing at the rquickjs callback boundary. Choose the
//! implementation when registering each function, including methods of handles
//! created later by JS. Ordinary scenes keep rquickjs's original callback.
use rquickjs::{
    Ctx, Function, IntoJs, Result, Value,
    function::{IntoJsFunc, ParamRequirement, Params},
};
use std::{cell::Cell, marker::PhantomData, rc::Rc, time::Instant};

macro_rules! groups {
    ($($name:ident => $label:literal),+ $(,)?) => {
        enum Group { $($name),+ }
        const GROUPS: &[&str] = &[$($label),+];
        $(pub(super) type $name<F, P> = Binding<F, P, { Group::$name as usize }>;)+
    };
}

groups! {
    Tree => "tree",
    Validation => "validation",
    Preflight => "preflight",
    Draw => "draw",
    Materials => "materials",
    Uploads => "uploads",
    Simulation => "simulation",
    Canvas => "canvas",
    Clock => "clock",
    Other => "other",
}

// Keep counters in runtime userdata so dynamically created objects belong to
// their own scene. Only standard types implementing rquickjs::JsLifetime are
// needed. Layout: active, total nanoseconds, then (nanoseconds, calls) pairs.
type Counters = Rc<Vec<Cell<u64>>>;
const ACTIVE: usize = 0;
const TOTAL: usize = 1;
const fn offset(group: usize) -> usize {
    2 + group * 2
}

pub(super) struct Profile {
    counters: Counters,
    step_ms: Option<f64>,
}

impl Profile {
    pub(super) fn install(ctx: &Ctx<'_>) -> std::result::Result<Self, String> {
        let counters = Rc::new(vec![Cell::new(0u64); offset(GROUPS.len())]);
        ctx.store_userdata(counters.clone())
            .map_err(|_| "Could not install QuickJS bridge counters".to_string())?;
        Ok(Self {
            counters,
            step_ms: None,
        })
    }

    pub(super) fn begin(&mut self) {
        self.step_ms = None;
        for slot in self.counters.iter() {
            slot.set(0);
        }
        self.counters[ACTIVE].set(1);
    }

    pub(super) fn finish(&mut self, step_ms: f64) {
        self.counters[ACTIVE].set(0);
        self.step_ms = Some(step_ms);
    }

    // JSON construction stays outside both the step and the draw.
    pub(super) fn take(&mut self) -> Option<serde_json::Value> {
        let step_ms = self.step_ms.take()?;
        let mut groups = serde_json::Map::new();
        let mut calls = 0;
        for (i, &name) in GROUPS.iter().enumerate() {
            let ms = self.counters[offset(i)].get() as f64 * 1e-6;
            let count = self.counters[offset(i) + 1].get();
            calls += count;
            groups.insert(name.into(), serde_json::json!({ "ms": ms, "calls": count }));
        }
        let rust_ms = self.counters[TOTAL].get() as f64 * 1e-6;
        Some(serde_json::json!({
            "rustMs": rust_ms,
            "calls": calls,
            "remainderMs": (step_ms - rust_ms).max(0.),
            "groups": groups,
        }))
    }
}

/// Same registration syntax as rquickjs::function::Func.
pub(super) struct Binding<F, P, const GROUP: usize>(F, PhantomData<P>);

impl<'js, F, P, const GROUP: usize> From<F> for Binding<F, P, GROUP>
where
    F: IntoJsFunc<'js, P>,
{
    fn from(callback: F) -> Self {
        Self(callback, PhantomData)
    }
}

impl<'js, F, P, const GROUP: usize> IntoJs<'js> for Binding<F, P, GROUP>
where
    F: IntoJsFunc<'js, P> + 'js,
{
    fn into_js(self, ctx: &Ctx<'js>) -> Result<Value<'js>> {
        Self::function(ctx.clone(), self.0)?.into_js(ctx)
    }
}

impl<F, P, const GROUP: usize> Binding<F, P, GROUP> {
    pub(super) fn function<'js>(ctx: Ctx<'js>, callback: F) -> Result<Function<'js>>
    where
        F: IntoJsFunc<'js, P> + 'js,
    {
        let counters = ctx.userdata::<Counters>().map(|c| Rc::clone(&c));
        if let Some(counters) = counters {
            let timed = Timed {
                callback,
                counters,
                index: offset(GROUP),
            };
            Function::new(ctx, timed)
        } else {
            Function::new(ctx, callback)
        }
    }
}

struct Timed<F> {
    callback: F,
    counters: Counters,
    index: usize,
}

impl<'js, F, P> IntoJsFunc<'js, P> for Timed<F>
where
    F: IntoJsFunc<'js, P>,
{
    fn param_requirements() -> ParamRequirement {
        F::param_requirements()
    }

    fn call<'a>(&self, params: Params<'a, 'js>) -> Result<Value<'js>> {
        let slots = &self.counters;
        if slots[ACTIVE].get() == 0 {
            return self.callback.call(params);
        }
        let before = slots[TOTAL].get();
        let start = Instant::now();
        let result = self.callback.call(params);
        let elapsed = start.elapsed().as_nanos() as u64;
        // A getter or validator may call back into Rust. Its own binding has
        // already charged its group. Only add the exclusive part here.
        let nested = slots[TOTAL].get() - before;
        let own = elapsed.saturating_sub(nested);
        slots[TOTAL].set(slots[TOTAL].get() + own);
        let ns = &slots[self.index];
        let calls = &slots[self.index + 1];
        ns.set(ns.get() + own);
        calls.set(calls.get() + 1);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rquickjs::{Context, Runtime};

    #[test]
    fn dynamic_handles_jobs_and_failed_calls_are_confined_to_one_step() {
        let runtime = Runtime::new().unwrap();
        let context = Context::full(&runtime).unwrap();
        let rejected = crate::track_rejections(&runtime);
        let mut profile = context.with(|ctx| {
            let profile = Profile::install(&ctx).unwrap();
            crate::tree::bind(&ctx.globals()).unwrap();
            crate::agent::bind(&ctx.globals(), Default::default()).unwrap();
            ctx.eval::<(), _>("const tree = createTransformTree(); clock()")
                .unwrap();
            profile
        });
        assert!(profile.take().is_none());
        profile.begin();
        let start = Instant::now();
        context.with(|ctx| {
            assert!(
                ctx.eval::<bool, _>(
                    r#"
                let failed = false;
                try { tree.update(0, new Float64Array([1])); } catch { failed = true; }
                Promise.resolve().then(() => clock());
                failed && tree.update(0, new Float64Array()).length === 0
            "#
                )
                .unwrap()
            );
        });
        crate::drain_jobs(&runtime, &rejected).unwrap();
        let step_ms = start.elapsed().as_secs_f64() * 1000.;
        profile.finish(step_ms);
        context.with(|ctx| ctx.eval::<(), _>("clock()").unwrap());
        let sample = profile.take().unwrap();
        assert_eq!(sample["calls"], 3);
        assert_eq!(sample["groups"]["tree"]["calls"], 2);
        assert_eq!(sample["groups"]["clock"]["calls"], 1);
        assert_eq!(sample["groups"]["other"]["calls"], 0);
        assert_eq!(sample["groups"].as_object().unwrap().len(), GROUPS.len());
        assert!(profile.take().is_none());
        profile.begin();
        profile.finish(0.25);
        let next = profile.take().unwrap();
        assert_eq!(next["calls"], 0);
        assert_eq!(next["rustMs"], 0.);
        assert_eq!(next["remainderMs"], 0.25);
    }

    #[test]
    fn nested_callbacks_share_one_interval_and_keep_their_own_counts() {
        let runtime = Runtime::new().unwrap();
        Context::full(&runtime).unwrap().with(|ctx| {
            let mut profile = Profile::install(&ctx).unwrap();
            ctx.globals()
                .set("outer", Tree::from(|f: Function| f.call::<_, i32>(())))
                .unwrap();
            ctx.globals()
                .set(
                    "inner",
                    Draw::from(|| {
                        std::thread::sleep(std::time::Duration::from_millis(1));
                        42
                    }),
                )
                .unwrap();
            profile.begin();
            let start = Instant::now();
            assert_eq!(ctx.eval::<i32, _>("outer(() => outer(inner))").unwrap(), 42);
            let step_ms = start.elapsed().as_secs_f64() * 1000.;
            profile.finish(step_ms);
            let sample = profile.take().unwrap();
            let groups = &sample["groups"];
            assert_eq!(sample["calls"], 3);
            assert_eq!(groups["tree"]["calls"], 2);
            assert_eq!(groups["draw"]["calls"], 1);
            let tree = groups["tree"]["ms"].as_f64().unwrap();
            let draw = groups["draw"]["ms"].as_f64().unwrap();
            let total = sample["rustMs"].as_f64().unwrap();
            assert!(draw > 0. && total <= step_ms);
            assert!((tree + draw - total).abs() < 1e-9);
            assert!((total + sample["remainderMs"].as_f64().unwrap() - step_ms).abs() < 1e-9);
        });
    }

    #[test]
    fn unprofiled_registration_stays_uninstrumented() {
        let runtime = Runtime::new().unwrap();
        Context::full(&runtime).unwrap().with(|ctx| {
            ctx.globals()
                .set("raw", Materials::from(|n: u32| n + 1))
                .unwrap();
            let mut profile = Profile::install(&ctx).unwrap();
            ctx.globals()
                .set("timed", Materials::from(|n: u32| n + 1))
                .unwrap();
            profile.begin();
            assert!(
                ctx.eval::<bool, _>("raw.length === timed.length && raw(1) === timed(1)")
                    .unwrap()
            );
            profile.finish(1.);
            assert_eq!(profile.take().unwrap()["calls"], 1);
        });
    }
}
