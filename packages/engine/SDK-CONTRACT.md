# Tide3D Beta-1 Public SDK Stability Contract

This document defines the frozen Beta-1 TypeScript authoring vocabulary shared across **Web (WebGPU)**, **macOS (Metal)**, **iOS (Metal)**, and **Android (Vulkan / GLES)** from a single game entry file.

Enforced automatically by:

```sh
node tools/three/sdk-contract.mjs
node tools/three/sdk-usage.mjs
```

---

## 1. Three Public Packages, One Vocabulary

| Package | Role | Frozen Beta-1 Core Symbols |
| --- | --- | --- |
| `@tide3d/three` | Familiar three.js r188 scene, camera, lights, PBR/Node materials, `InstancedMesh`, post-processing passes | Standard Three.js r188 objects + `TideRenderer` + bounded `InstancedMesh` frustum culling |
| `@tide3d/engine` | Fixed-step game loop, levels, physics, models, UI/HUD, world partitioning, streaming, HLOD, external asset packs | `Game`, `GamePanel`, `GameSession`, `Models`, `GameAudio`, `GameUI`, `Actors`, `GameAssets`, `WorldPartition`, `streamPartition`, `StaticCluster`, `StaticScatter`, `DetailLevels`, `Atmosphere`, `AssetPack`, `openAssetPack`, `levels`, `physics`, `models`, `ui`, `audio`, `hud` |
| `@tide3d/engine/forge` | Procedural asset production (L1 Geometry/Materials/Decals → L2 Parts → L3 Assets → P5 BC7/KTX2 bake & `.tfb` streaming) | `Geometry`, `GeometryBuilder`, `Materials`, `Parts`, `Assets`, `Decals`, `ForgeCache`, `encodeBakedArchive`, `loadBakedArchive`, `encodeKtx2Bc7`, `decodeKtx2Bc7`, `bakeCellArchives`, `streamForgeCells`, `MATERIAL_PRESET_IDS` |

## 2. Hard Invariants Verified on Every PR

1. **Runtime ↔ TypeScript Declaration Parity**: Every runtime value exported by `packages/engine/index.js` and `packages/engine/forge.js` MUST have a matching export in `packages/engine/index.d.ts` / `packages/engine/forge.d.ts`. Internal helpers must never leak through wildcard re-exports.
2. **Zero Platform Glue in Game Code**: Game entries (`examples/*/main.ts`) must never import `node:*` builtins, call `require()`, inspect `navigator.userAgent` / `process.platform`, or access private host bridges (`__tideAssetPack`, `__tideHost`).
3. **Single Simulation Authority**: Fixed-step simulation (`Game`, `NetworkFlow`, `Delivery`, world snapshots) owns persistent gameplay state; views (`WorldPartition`, `StaticCluster`, `AssetPack`, cameras) hold presentation resources only and never mutate simulation outcomes.
4. **Independent Rust Core & Tree-Shaking**: The Rust engine remains usable without JavaScript or a DOM; optional engine kits (`WorldPartition`, `streamPartition`, `NetworkFlow`, `Forge`) tree-shake cleanly when unused.
