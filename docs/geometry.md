# Built-in geometry

Use a shape as the key for a batch of instances. Each vertex has a unit normal and a UV pair with the origin at the upper left. Meshes use counterclockwise front faces seen from the outside, an identity transform and a white material. A position of zero places the center of the bounding box at the origin. Set dimensions through the instance scale.

| Shape | Local dimensions and orientation | Full triangles | Coarse triangles |
| --- | --- | ---: | ---: |
| `Geometry::Box` | Unit cube with sharp edges | 12 | 12 |
| `Geometry::Sphere` | Radius 0.5, poles on Y | 2,208 | 48 |
| `Geometry::Icosahedron` | Radius 0.5, subdivided regular icosahedron with a triangular UV patch per face | 320 | 80 |
| `Geometry::Cylinder` | Radius 0.5, height 1, Y axis, both caps closed | 192 | 32 |
| `Geometry::Cone` | Radius 0.5 at the base, tip at Y = 0.5, height 1 | 96 | 16 |
| `Geometry::Torus` | XY ring around Z, major radius 0.37, tube radius 0.13 | 1,536 | 192 |
| `Geometry::Plane` | Unit square in XY, facing +Z | 2 | 2 |

## Reuse geometry

```rust
use tide3d_core::{Geometry, GeometryCache};

let mut geometry = GeometryCache::new();
let (high, low) = geometry.get(Geometry::Sphere);
assert_eq!(high.indices.len() / 3, 2208);
assert_eq!(low.indices.len() / 3, 48);
assert_eq!(geometry.len(), 1);
```

The [cache](../crates/tide3d-core/src/geometry.rs) creates geometry on the first lookup. Each call borrows the mesh pair for a single shape. Upload it once and drive per-object changes through instance data. The plane and box share one mesh between both levels, as indicated by `has_lod() == false`. The curved shapes reduce segment counts at the coarse level. The choice of when to switch belongs to the renderer.

Call `clear()` to release the CPU mesh storage. To edit individual vertices or assign another material, call `Geometry::Sphere.mesh()` or `Geometry::Sphere.lod()` for an independent owned mesh. These functions generate a new allocation on each call, so keep the result outside animation loops.

Run `cargo test --locked -p tide3d-core geometry` to check counts, dimensions, normals, winding, UVs and cache reuse. The tests also weld positions across duplicated UV and cap seams to verify that every edge of a closed shape has an oppositely oriented neighbor.
