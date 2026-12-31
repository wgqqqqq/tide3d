import { bundleGame } from '../../tools/three/native/game-bundle.mjs';
import { runInThisContext } from 'node:vm';
const { bundle } = await bundleGame('examples/harbor-kit/verify-bounds.ts');
runInThisContext(bundle.toString(), { displayErrors: false });
