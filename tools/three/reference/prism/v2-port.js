import { background } from './background.js';
import { scene, camera } from './v2-host.js';
export * from './v2-host.js';
background(scene, camera);
import { sprites } from './sprites.js';
import { renderer } from './v2-host.js';
sprites(scene, camera, renderer);
