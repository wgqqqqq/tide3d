# Tide Harbor — 《最后一车灯油 · 万人港城》 (`examples/tide-harbor/`)

Tide3D **Beta-2 Flagship Showcase** uniting all core engine capabilities in one zero-platform-branch TypeScript entry:

- **10,000 active persistent agents** (`480` articulated Forge trucks/tankers + `9,520` humanoid harbor workers) running at 60 Hz in Rust `NetworkFlow`.
- **Real 3D Raycaster picking** (`P` or pointer click) of any of the 480 vehicles to inspect its driver, cargo, order ID, and destination, plus live cross-district tracking (`V`).
- **Dusk harbor city**: 384 BC7-textured Forge buildings + 2-tier HLOD (`StaticCluster`), warm glowing streetlamps & windows, southern harbor ocean, docked Forge freighter, and gantry cranes.
- **On-demand external versioned GLB landmarks** (`west-refinery.glb` + `east-lighthouse.glb` sharing `harbor-granite.png`) streamed via `openAssetPack()` + `streamPartition`.
- **Complete gameplay & persistence loop**: central drawbridge closure detour (`Space`), full harbor blockade (`X`), raider defense (`F`), East Lighthouse ignition strictly gated on real lamp-oil arrival (`E`), and cross-process save/reload (`K`).

```sh
node tools/three/reference/beta2-flagship-harbor.mjs target/beta-2/tide-harbor
```
