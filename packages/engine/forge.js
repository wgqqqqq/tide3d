// Tide3D Forge — Procedural Asset Production SDK (@tide3d/engine/forge).
// L1 (Geometry, Materials, Decals) -> L2 (Parts) -> L3 (Assets: P0-P4) + Cache & P5 Bake Archive.
export {
  canonicalize,
  clamp01,
  createRng,
  hashParams,
  hashString,
  normalizeSeed,
  tileFbm2D,
  tileRidged2D,
  tileValueNoise2D,
  tileWorley2D,
} from './forge/seed.js';
export {
  ForgeCache,
  createForgeCache,
  defaultForgeCache,
  geometryByteSize,
  textureByteSize,
} from './forge/cache.js';
export { Geometry, GeometryBuilder } from './forge/geometry.js';
export {
  MATERIAL_PRESET_IDS,
  Materials,
  bakeAsphaltMaps,
  bakeGalvanizedSteelMaps,
  bakePaintedSteelMaps,
  bakeRockMaps,
  bakeRubberMaps,
  bakeWeatheredConcreteMaps,
  bakeWoodPlankMaps,
} from './forge/materials.js';
export {
  bakeManifestToArchive,
  compressMaterialPacketBc7,
  decodeBakedArchive,
  decodeKtx2Bc7,
  decompressMaterialPacketBc7,
  encodeBakedArchive,
  encodeKtx2Bc7,
  loadBakedArchive,
} from './forge/bake.js';
export { bakeCellArchives, streamForgeCells } from './forge/streaming.js';
export {
  DecalAtlas,
  Decals,
  createDoorSpecsDecalMaterial,
  createSideDecalMaterial,
} from './forge/decals.js';
export { Parts } from './forge/parts.js';
import { createContainer, createContainerYard } from './forge/assets.js';
import { createCrane, createFreighter, createHarbor, createWarehouse } from './forge/harbor.js';
import { createBuilding, createDistrict, createRoad, createStreetLight } from './forge/urban.js';
import { createGrove, createOcean, createRock, createTree } from './forge/nature.js';

export { createContainer, createContainerYard } from './forge/assets.js';
export { createCrane, createFreighter, createHarbor, createWarehouse } from './forge/harbor.js';
export { createBuilding, createDistrict, createRoad, createStreetLight } from './forge/urban.js';
export { createGrove, createOcean, createRock, createTree } from './forge/nature.js';

export const Assets = Object.freeze({
  container: createContainer,
  containerYard: createContainerYard,
  crane: createCrane,
  warehouse: createWarehouse,
  freighter: createFreighter,
  harbor: createHarbor,
  road: createRoad,
  streetLight: createStreetLight,
  building: createBuilding,
  district: createDistrict,
  tree: createTree,
  grove: createGrove,
  rock: createRock,
  ocean: createOcean,
});
