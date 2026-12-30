import { background } from './background.js';
import { scene, camera } from './v1-host.js';
export * from './v1-host.js';
background(scene, camera);
import { sprites } from './sprites.js';
import { renderer } from './v1-host.js';
sprites(scene, camera, renderer);
