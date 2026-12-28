//! Bulk geometry kernels. Only borrowed numeric slices enter scoped Rust jobs.
//! The QuickJS context and all object access stay on the calling thread.
use rquickjs::{Object, TypedArray, function::Func};
use tide3d::{
    geometry::{self, Triangles},
    world::Jobs,
};

pub(crate) fn bind<'js>(api: &Object<'js>) -> rquickjs::Result<()> {
    api.set("generateGeometry", Func::from(generate))?;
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

/// Parse the original constructor metadata. A missing fast path is signaled
/// by null so unusual JavaScript inputs retain the stock constructor.
fn generate<'js>(kind: String, params: Object<'js>) -> rquickjs::Result<Option<Object<'js>>> {
    use geometry::PrimitiveMesh;
    let number = |key: &str| params.get::<_, f64>(key);
    let segments = |key: &str| number(key).map(|n| n.floor() as u32);
    let theta = || -> rquickjs::Result<_> { Ok([number("thetaStart")?, number("thetaLength")?]) };
    let mesh = match kind.as_str() {
        "PlaneGeometry" => PrimitiveMesh::plane(
            [number("width")?, number("height")?],
            [segments("widthSegments")?, segments("heightSegments")?],
        ),
        "BoxGeometry" => PrimitiveMesh::cuboid(
            [number("width")?, number("height")?, number("depth")?],
            [
                segments("widthSegments")?,
                segments("heightSegments")?,
                segments("depthSegments")?,
            ],
        ),
        "SphereGeometry" => PrimitiveMesh::sphere(
            number("radius")?,
            [segments("widthSegments")?, segments("heightSegments")?],
            [number("phiStart")?, number("phiLength")?],
            theta()?,
        ),
        "CylinderGeometry" => PrimitiveMesh::cylinder(
            [number("radiusTop")?, number("radiusBottom")?],
            number("height")?,
            [segments("radialSegments")?, segments("heightSegments")?],
            params.get("openEnded")?,
            theta()?,
        ),
        _ => None,
    };
    let Some(mesh) = mesh else {
        return Ok(None);
    };
    let ctx = params.ctx().clone();
    let out = Object::new(ctx.clone())?;
    out.set("position", TypedArray::new(ctx.clone(), mesh.positions)?)?;
    out.set("normal", TypedArray::new(ctx.clone(), mesh.normals)?)?;
    out.set("uv", TypedArray::new(ctx.clone(), mesh.uvs)?)?;
    // 65535 is reserved for primitive restart on the 16-bit index path.
    if mesh.indices.iter().any(|&i| i >= u16::MAX as u32) {
        out.set("index", TypedArray::new(ctx, mesh.indices)?)?;
    } else {
        let short: Vec<u16> = mesh.indices.into_iter().map(|i| i as u16).collect();
        out.set("index", TypedArray::new(ctx, short)?)?;
    }
    out.set("groups", mesh.groups.into_flattened())?;
    Ok(Some(out))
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

    #[test]
    fn geometry_index_restart_boundary() {
        let rt = rquickjs::Runtime::new().unwrap();
        let ctx = rquickjs::Context::full(&rt).unwrap();
        ctx.with(|ctx| {
            super::bind(&ctx.globals()).unwrap();
            assert!(
                ctx.eval::<bool, _>(
                    r#"
                const plane = n => generateGeometry('PlaneGeometry', {
                  width: 2, height: 2, widthSegments: n, heightSegments: n
                });
                const compact = plane(254).index;
                const wide = plane(255).index;
                compact instanceof Uint16Array && compact[compact.length - 2] === 65024 &&
                wide instanceof Uint32Array && wide[wide.length - 2] === 65535 &&
                plane(0) == null && plane(2000000) == null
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
        assert_eq!(result["preserved"], true);
        assert_eq!(
            result["matches"],
            serde_json::json!([true, true, true, true, true, true, true, true, true])
        );
        assert_eq!(result["stats"]["generated"], 26);
        assert_eq!(result["stats"]["generatedVertices"], 22985);
        assert_eq!(result["stats"]["normals"], 4);
        assert_eq!(result["stats"]["boxes"], 4);
        assert_eq!(result["stats"]["spheres"], 4);
    }
}
