# Tide3D Forge — Realistic Industrial Container & 1,000-Container Yard

Demonstrates `@tide3d/engine/forge` (P0 + P1):

- **L1 Geometry**: beveled structural rails, corner posts, and true 3D trapezoidal corrugated steel walls & roof.
- **L1 PBR Materials**: multi-channel painted steel, galvanized steel, weathered wet concrete, wood plank interior floor, and rubber door gaskets (BaseColor + Normal + packed ORM AO/Roughness/Metalness + wet clearcoat).
- **L1 Decals**: pure-pixel weathered shipping company stencils, ISO codes, and a shared `DecalAtlas` with zero DOM/Canvas2D dependency.
- **L2 Parts**: ISO 1161 corner castings, steel I-beams, flanged pipes, hinges, and cam-locking door bars.
- **L3 Assets**: interactive 40ft & 20ft ISO shipping containers with swinging double doors, 3-tier LOD, and static physics colliders, backed by a 1,000-container instanced yard sharing a bounded texture palette.

## Controls

- `E` / `DOOR`: open or close hero container rear doors
- `V` / `NEXT VIEW`: cycle cameras (`HERO 3/4`, `REAR DOORS`, `SIDE DETAIL`, `YARD 1000`)
- `L` / `LOD`: switch LOD tier (`LOD0`, `LOD1`, `LOD2`)

## Verify

```sh
node --test packages/engine/forge.test.mjs
node tools/three/sdk-usage.mjs forge-container
node tools/three/reference/forge-container.mjs
```
