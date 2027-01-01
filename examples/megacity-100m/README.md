# Megacity 100M (`examples/megacity-100m/`)

Alpha-3 extreme geometry & streaming stress tier: **10,000 buildings** across a `20 × 20` (`400`-cell, `1.28 km × 1.28 km`) metropolis with **> 100,000,000 real procedural source triangles** (4 architectural archetypes, each ≥ 10,080 triangles built via Forge `Geometry.box().bevel().corrugate()` + `Geometry.cylinder()` + `Geometry.merge()`), 4 shared BC7 4:1 VRAM PBR materials, and 3-tier streaming HLOD (`LOD0` full source → `LOD1` mid BC7 → `LOD2` Rust `StaticCluster` far proxy → Unloaded).

Separately reports:
1. **Source triangles** (`sourceTriangles`, > 100M across all 10,000 buildings)
2. **Resident triangles** (`residentTriangles`, active GPU buffers across LOD0 + LOD1 + LOD2 cells)
3. **Submitted triangles** (`submittedTriangles`, after camera frustum culling)
4. **Actual drawn triangles & draw calls** (`frame.triangles`, `frame.draws` from `tide3d-three` Metal / WebGPU)

```sh
node tools/three/reference/alpha3-megacity-100m.mjs target/alpha-3/megacity-100m
```
