// Standalone control. No Tide3D host, SDK, simulation binary or rendering backend.
import { init } from '@dimforge/rapier3d-compat';
init()
  .then(() => import('shipping-entry'))
  .catch((error) => {
    console.error(error);
    globalThis.__fault = String(error);
    document.body.textContent = String(error);
  });
