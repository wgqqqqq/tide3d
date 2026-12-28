//! Bulk geometry kernels. Only borrowed numeric slices enter scoped Rust jobs.
//! The QuickJS context and all object access stay on the calling thread.
use rquickjs::{Object, TypedArray, function::Func};
use tide3d::{
    geometry::{self, Triangles},
    world::Jobs,
};

pub(crate) fn bind<'js>(api: &Object<'js>) -> rquickjs::Result<()> {
    let jobs = Jobs::new(4).with_grain(8192);
    api.set(
        "geometryNormals",
        Func::from(move |p: TypedArray<'js, f32>, index: Option<Object<'js>>| {
            let result = match index.as_ref() {
                Some(index)
                    if let Some(i) = index.as_typed_array::<u16>()
                        && i.as_raw().is_some()
                        && p.as_raw().is_some() =>
                {
                    geometry::vertex_normals(jobs, p.as_ref(), Triangles::U16(i.as_ref()))
                }
                Some(index)
                    if let Some(i) = index.as_typed_array::<u32>()
                        && i.as_raw().is_some()
                        && p.as_raw().is_some() =>
                {
                    geometry::vertex_normals(jobs, p.as_ref(), Triangles::U32(i.as_ref()))
                }
                None if p.as_raw().is_some() => {
                    geometry::vertex_normals(jobs, p.as_ref(), Triangles::Flat)
                }
                _ => None,
            };
            result
                .map(|data| TypedArray::new(p.ctx().clone(), data))
                .transpose()
        }),
    )?;
    api.set(
        "geometryBounds",
        Func::from(move |p: TypedArray<'js, f32>, sphere: bool| {
            let data = if p.as_raw().is_some() {
                geometry::bounds(jobs, p.as_ref(), sphere)
            } else {
                None
            };
            data.map(|b| {
                let [x, y, z] = b.min;
                let [u, v, w] = b.max;
                TypedArray::new(
                    p.ctx().clone(),
                    vec![x, y, z, u, v, w, b.radius.unwrap_or_default()],
                )
            })
            .transpose()
        }),
    )
}

#[cfg(test)]
mod tests {
    #[test]
    fn geometry_views_and_indices() {
        let rt = rquickjs::Runtime::new().unwrap();
        let ctx = rquickjs::Context::full(&rt).unwrap();
        ctx.with(|ctx| {
            super::bind(&ctx.globals()).unwrap();
            assert!(
                ctx.eval::<bool, _>(
                    r#"
                const points = new Float32Array([42,0,0,0,2,0,0,0,2,0,-42]).subarray(1,10);
                [null,new Uint16Array([0,1,2]),new Uint32Array([0,1,2])].every(index =>
                    geometryNormals(points,index).join() === '0,0,1,0,0,1,0,0,1'
                ) && geometryNormals(points,new Uint16Array([0,1,3])) == null &&
                geometryBounds(points,true)[6] === Math.SQRT2 &&
                geometryBounds(points,false).join() === '0,0,0,2,2,0,0'
            "#
                )
                .unwrap()
            );
        });
    }

    // This fixture uses the same native adapter and JS modules as a game.
    // No GPU or external assets are required.
    #[test]
    #[ignore = "requires tools/three/native npm dependencies and a three.core.js build"]
    fn geometry_sdk() {
        let output = std::process::Command::new("node")
            .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
            .arg("tools/three/native/geometry-probe.mjs")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let result = crate::agent::simulate(std::str::from_utf8(&output.stdout).unwrap()).unwrap();
        println!("{result}");
        assert_eq!(result["same"], true);
        assert_eq!(result["stats"]["normals"], 4);
        assert_eq!(result["stats"]["boxes"], 4);
        assert_eq!(result["stats"]["spheres"], 4);
    }
}
