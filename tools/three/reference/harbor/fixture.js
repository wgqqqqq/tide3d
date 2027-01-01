// Import the production constructors in both test bundles. The test picks
// which implementation supplies the three simulation classes.
import {
  buildFootpaths,
  buildHarborRoads,
  buildVehiclePlans,
  createHarborVehicles,
  createHarborWalkers,
  createHarborDelivery,
} from '../../../../examples/tide-harbor/world.ts';

globalThis.makeHarborFixture = (saved = {}) => {
  const roads = buildHarborRoads();
  const paths = buildFootpaths();
  const plans = buildVehiclePlans(roads);
  return {
    roads,
    paths,
    vehicles: createHarborVehicles(roads, plans, saved.vehicles),
    walkers: createHarborWalkers(paths, saved.walkers),
    cargo: createHarborDelivery(roads, plans, saved.cargo),
  };
};
