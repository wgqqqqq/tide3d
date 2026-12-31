# Tide3D Forge — Waterfront Harbor City District (P0–P5)

Full procedural waterfront city combining:

- **P0/P1**: 240 instanced corrugated containers + interactive door container
- **P2**: Quay gantry cranes, port warehouses, and docked cargo freighter
- **P3**: Wet asphalt boulevard, crosswalks, curbs, streetlights, and 6 multi-story architectural buildings
- **P4**: Coastal pine grove (48 instanced trees), mossy wet shoreline boulders, and animated multi-wave ocean
- **P5**: `ForgeCache.exportBakeManifest()` + `tools/three/forge-bake.mjs` offline `TFORGE1` binary baking

## Verify

```sh
node --test packages/engine/forge.test.mjs
node tools/three/sdk-usage.mjs forge-district
TIDE_JS_BIN="$PWD/target/release/tide-js" node tools/three/reference/forge-district.mjs
```
