// QuickJS has no navigator.gpu. Use this separately labelled renderer
// substitution only for the original author's native portability trial.
export * from '@tide3d/three';
export { TideRenderer as WebGPURenderer } from '@tide3d/three';
globalThis.localStorage = globalThis.__tideStorage;
