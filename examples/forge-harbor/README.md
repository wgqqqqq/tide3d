# Tide3D Forge — Procedural Maritime Harbor (P2)

Demonstrates P2 industrial machinery and port composition in `@tide3d/engine/forge`:

- `Assets.harbor`: composes quay apron, crane rails, harbor water, quay cranes, industrial warehouses, docked freighters, and an instanced container yard on one shared `ForgeCache`.
- `Assets.crane`: ship-to-shore gantry crane with articulated trolley, hoist spreader, slewing (`rotateTo`), and beacon lighting (`setPower`).
- `Assets.warehouse`: corrugated steel warehouse with structural steel pilasters, pitched roof, animated roll-up bay doors, and switchable bay lighting (`setPower`).
- `Assets.freighter`: procedural container cargo ship with stepped hull, illuminated bridge tower, radar mast, navigation lights, and instanced deck cargo.

## Verify

```sh
node --test packages/engine/forge.test.mjs
node tools/three/sdk-usage.mjs forge-harbor
TIDE_JS_BIN="$PWD/target/release/tide-js" node tools/three/reference/forge-harbor.mjs
```
